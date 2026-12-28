// Sign-in and shared storage on Firebase. The screens keep working on one plain
// `state` object: this file builds it from Firestore and writes back what changed.
//
//   users/{uid}                 name, currency, pid, friends { pid: name }
//   users/{uid}/expenses/{id}   expenses outside groups, private to that person
//   groups/{gid}                details, members [pid], people { pid: { name, uid } }, uids [uid]
//   groups/{gid}/expenses/{id}  shared expenses
//   invites/{code}              which group a link opens, and who hasn't joined yet
//
// Inside a group people have a pid, so someone can be added before they sign up.
// On screen the same person must be one friend everywhere, so pids are translated
// to a single id per account ("me" for the signed-in person) on the way in and out.
import { checkExpense, emptyState, repeatsDue, uid as newId } from './model.js';

const SDK = 'https://www.gstatic.com/firebasejs/13.5.1';
const plain = (value) => JSON.parse(JSON.stringify(value)); // Firestore refuses undefined

/** A short, stable id for an account. Longer than a pid, so the two never collide. */
function accountId(uid) {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (const ch of uid) {
    a = Math.imul(a ^ ch.charCodeAt(0), 2654435761);
    b = Math.imul(b ^ ch.charCodeAt(0), 1597334677);
  }
  return `u${(a >>> 0).toString(36).padStart(7, '0')}${(b >>> 0).toString(36).padStart(7, '0')}`;
}

const keys = (map, f) => Object.fromEntries(Object.entries(map ?? {}).map(([k, v]) => [f(k), v]));
const translate = (e, f) => ({
  ...e, paid: keys(e.paid, f), shares: keys(e.shares, f),
  split: { ...e.split, participants: e.split.participants.map(f), values: keys(e.split.values, f) },
});

export async function openCloud(config, emulators) {
  const [{ initializeApp }, A, F] = await Promise.all(['app', 'auth', 'firestore'].map((m) => import(`${SDK}/firebase-${m}.js`)));
  const app = initializeApp(config);
  const auth = A.getAuth(app);
  const db = F.initializeFirestore(app, { localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) });
  if (emulators) {
    A.connectAuthEmulator(auth, emulators.auth, { disableWarnings: true });
    F.connectFirestoreEmulator(db, ...emulators.firestore);
  }
  await auth.authStateReady();
  return new Cloud(auth, db, A, F);
}

class Cloud {
  constructor(auth, db, A, F) {
    Object.assign(this, { auth, db, A, F });
    this.groups = new Map();
    this.expenses = new Map(); // gid, or '' for private ones -> Map of documents
    this.stops = new Map();
    this.views = new Map(); // gid -> { toScreen, toCloud }
    this.advancing = new Set();
  }

  get user() { return this.auth.currentUser; }

  signIn() {
    const provider = new this.A.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    return this.A.signInWithPopup(this.auth, provider);
  }

  async signOut() {
    const synced = await Promise.race([this.F.waitForPendingWrites(this.db).then(() => true), new Promise((r) => { setTimeout(r, 5000, false); })]);
    if (!synced) throw new Error('Some changes haven’t been uploaded yet. Connect to the internet, then sign out.');
    for (const stop of this.stops.values()) stop();
    await this.A.signOut(this.auth);
    await this.F.terminate(this.db);
    // Leaves nothing readable behind on a shared computer.
    await this.F.clearIndexedDbPersistence(this.db).catch(() => {});
  }

  ref(...path) { return this.F.doc(this.db, ...path); }

  expenseRef(gid, id) { return gid ? this.ref('groups', gid, 'expenses', id) : this.ref('users', this.user.uid, 'expenses', id); }

  // ---------- reading ----------
  start({ onState, onError, onOffline }) {
    Object.assign(this, { onState, onError });
    const { F } = this;
    this.waiting = new Set(['profile', 'groups', '']);
    this.stops.set('profile', F.onSnapshot(this.ref('users', this.user.uid), (snap) => {
      if (!snap.exists() && snap.metadata.fromCache) { onOffline(); return; }
      this.profile = snap.data() ?? null;
      this.arrived('profile');
    }, (e) => this.fail(e)));
    this.watchExpenses('');
    const mine = F.query(F.collection(this.db, 'groups'), F.where('uids', 'array-contains', this.user.uid));
    this.stops.set('groups', F.onSnapshot(mine, (snap) => {
      this.groups = new Map(snap.docs.map((d) => [d.id, d.data()]));
      for (const gid of this.groups.keys()) if (!this.stops.has(`e:${gid}`)) this.watchExpenses(gid);
      for (const gid of this.expenses.keys()) {
        if (gid && !this.groups.has(gid)) {
          this.stops.get(`e:${gid}`)?.();
          this.stops.delete(`e:${gid}`);
          this.expenses.delete(gid);
          this.waiting.delete(gid);
        }
      }
      this.arrived('groups');
    }, (e) => this.fail(e)));
  }

  watchExpenses(gid, attempt = 0) {
    const { F } = this;
    if (!this.expenses.has(gid)) { this.expenses.set(gid, new Map()); this.waiting.add(gid); }
    const where = gid ? F.collection(this.db, 'groups', gid, 'expenses') : F.collection(this.db, 'users', this.user.uid, 'expenses');
    this.stops.set(gid ? `e:${gid}` : 'private', F.onSnapshot(where, (snap) => {
      this.expenses.set(gid, new Map(snap.docs.map((d) => [d.id, d.data()])));
      this.arrived(gid);
      if (!snap.metadata.fromCache && !snap.metadata.hasPendingWrites) this.advance(gid);
    }, (error) => {
      // A group made a moment ago may not have reached the server yet.
      if (gid && this.groups.has(gid) && attempt < 6) setTimeout(() => { if (this.groups.has(gid)) this.watchExpenses(gid, attempt + 1); }, 500 * 2 ** attempt);
      else if (!gid || this.groups.has(gid)) this.fail(error);
    }));
  }

  arrived(what) {
    this.waiting.delete(what);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { if (!this.waiting.size) this.onState(this.build()); }, 0);
  }

  fail(error) {
    const text = {
      'permission-denied': 'That change was refused, because you no longer have access or the group changed.',
      'resource-exhausted': 'The free daily limit has been reached. Changes will upload when it resets.',
    };
    this.onError(text[error.code] ?? `Syncing hit a problem (${error.code ?? error.message}).`);
  }

  build() {
    const me = this.user.uid;
    const { profile } = this;
    const s = { ...emptyState(), ready: Boolean(profile), currency: profile?.currency ?? 'USD', lastBackup: profile?.lastBackup ?? null };
    const names = new Map([['me', profile?.name ?? 'You']]);
    if (!profile) return s;

    const idOf = (uid) => (uid === me ? 'me' : accountId(uid));
    this.uidOf = new Map([['me', me]]);
    this.pidOf = new Map([['me', profile.pid]]);
    const owner = new Map([[profile.pid, me]]); // pid -> account that has claimed it anywhere
    const open = [...this.groups].filter(([, g]) => !g.deleted).sort(([a, x], [b, y]) => (x.createdAt - y.createdAt) || (a < b ? -1 : 1));
    for (const [, g] of open) {
      for (const [pid, p] of Object.entries(g.people)) {
        const uid = p.uid ?? p.was;
        if (!uid) continue;
        owner.set(pid, uid);
        this.uidOf.set(idOf(uid), uid);
        if (!this.pidOf.has(idOf(uid))) this.pidOf.set(idOf(uid), pid);
      }
    }
    const anywhere = (pid) => (owner.has(pid) ? idOf(owner.get(pid)) : pid);
    const take = (docs, gid, f) => {
      for (const [id, e] of docs ?? []) {
        if (e.moved) continue;
        try {
          const out = { ...translate(e, f), id, groupId: gid || null };
          out.comments = e.comments.map((c) => ({ ...c, by: c.uid && idOf(c.uid) }));
          out.createdBy = idOf(e.createdUid ?? me);
          out.editedBy = e.editedUid ? idOf(e.editedUid) : null;
          if (checkExpense(out, (p) => names.has(p))) s.expenses.push(out);
        } catch { /* a damaged document is left out instead of breaking every balance */ }
      }
    };

    this.views.clear();
    for (const [gid, g] of open) {
      const toScreen = new Map();
      const used = new Set();
      const entries = Object.entries(g.people);
      for (const [pid, p] of entries) {
        const uid = p.uid ?? p.was;
        if (uid && !used.has(idOf(uid))) { toScreen.set(pid, idOf(uid)); used.add(idOf(uid)); }
      }
      for (const [pid] of entries) {
        if (toScreen.has(pid)) continue;
        const id = used.has(anywhere(pid)) ? pid : anywhere(pid);
        toScreen.set(pid, id);
        used.add(id);
      }
      this.views.set(gid, { toScreen, toCloud: new Map([...toScreen].map(([pid, id]) => [id, pid])) });
      for (const [pid, p] of entries) if (!names.has(toScreen.get(pid)) || p.uid) if (toScreen.get(pid) !== 'me') names.set(toScreen.get(pid), String(p.name));
      s.groups.push({
        id: gid, name: g.name, type: g.type, currency: g.currency, simplify: g.simplify, members: g.members.map((p) => toScreen.get(p)).filter(Boolean),
        joined: entries.filter(([, p]) => p.uid).map(([pid]) => toScreen.get(pid)),
      });
    }
    for (const [pid, n] of Object.entries(profile.friends ?? {})) if (!names.has(anywhere(pid))) names.set(anywhere(pid), n);
    for (const [gid] of open) take(this.expenses.get(gid), gid, (p) => this.views.get(gid).toScreen.get(p) ?? p);
    take(this.expenses.get(''), '', anywhere);
    s.people = [...names].map(([id, name]) => ({ id, name }));
    return s;
  }

  // ---------- writing ----------
  /** The pid to store for someone in a group (or in private expenses when gid is empty). */
  pid(id, gid) { return (gid && this.views.get(gid)?.toCloud.get(id)) ?? this.pidOf?.get(id) ?? id; }

  expenseDoc(e) {
    const { id, groupId, createdBy, editedBy, ...rest } = translate(e, (p) => this.pid(p, e.groupId));
    const old = this.expenses.get(e.groupId ?? '')?.get(id);
    return plain({ ...rest, comments: e.comments.map(({ by, ...c }) => c), createdUid: old?.createdUid ?? this.user.uid });
  }

  /** Uploads the difference a change made. Works offline: writes queue until there's a connection. */
  save(changes, after) {
    const { F } = this;
    const me = this.user.uid;
    const batch = F.writeBatch(this.db);
    const nameOf = (id) => after.people.find((p) => p.id === id).name;
    const profile = {};
    const friends = {};
    const renamed = [];

    if (!this.profile) {
      this.profile = { pid: newId(), friends: {} };
      this.pidOf = new Map([['me', this.profile.pid]]);
      Object.assign(profile, { pid: this.profile.pid, createdAt: Date.now(), name: nameOf('me'), currency: after.currency });
    }
    for (const key of ['currency', 'lastBackup']) if (key in changes.settings) profile[key] = after[key];
    for (const { id, after: person } of changes.people) {
      if (id === 'me') { profile.name = person.name; renamed.push([id, person.name]); continue; }
      if (!person) friends[this.pid(id)] = F.deleteField();
      else { friends[this.pid(id)] = person.name; renamed.push([id, person.name]); }
    }
    if (Object.keys(friends).length) profile.friends = friends;
    if (Object.keys(profile).length) batch.set(this.ref('users', me), profile, { merge: true });
    for (const [id, name] of renamed) {
      for (const [gid, view] of this.views) if (view.toCloud.has(id)) batch.update(this.ref('groups', gid), { [`people.${view.toCloud.get(id)}.name`]: name });
    }

    const whole = new Set(); // groups deleted or restored as a unit, expenses included
    for (const { id: gid, before, after: g } of changes.groups) {
      const ref = this.ref('groups', gid);
      const known = this.groups.get(gid);
      if (!g || (!before && known)) {
        whole.add(gid);
        batch.update(ref, { deleted: !g });
        continue;
      }
      const details = { name: g.name, type: g.type, currency: g.currency, simplify: g.simplify };
      const entry = (id) => ({ name: nameOf(id), uid: this.uidOf?.get(id) ?? (id === 'me' ? me : null) });
      if (!before) {
        const people = Object.fromEntries(g.members.map((id) => [this.pid(id), entry(id)]));
        batch.set(ref, { ...details, createdAt: Date.now(), members: g.members.map((id) => this.pid(id)), people, uids: Object.values(people).map((p) => p.uid).filter(Boolean) });
        continue;
      }
      batch.update(ref, details);
      for (const id of g.members.filter((m) => !before.members.includes(m))) {
        const e = entry(id);
        batch.update(ref, { members: F.arrayUnion(this.pid(id, gid)), [`people.${this.pid(id, gid)}`]: e, ...(e.uid && { uids: F.arrayUnion(e.uid) }) });
      }
      for (const id of before.members.filter((m) => !g.members.includes(m))) {
        this.remove(batch, gid, this.pid(id, gid));
        // Whoever was removed may still hold the link, so it stops working.
        if (known?.invite) { batch.update(ref, { invite: null }); batch.delete(this.ref('invites', known.invite)); }
      }
    }

    for (const { id, before, after: e } of changes.expenses) {
      const gid = e ? e.groupId : before.groupId;
      if (whole.has(gid)) continue;
      const ref = this.expenseRef(gid, id);
      if (!e) { batch.update(ref, { deleted: true, editedUid: me, updatedAt: Date.now() }); continue; }
      const strip = ({ comments, ...rest }) => JSON.stringify(rest);
      if (before && strip(before) === strip(e) && e.comments.length > before.comments.length) {
        batch.update(ref, { comments: F.arrayUnion(...e.comments.slice(before.comments.length).map(({ by, ...c }) => ({ ...c, uid: me }))) });
        continue;
      }
      const doc = this.expenseDoc(e);
      const exists = this.expenses.get(gid ?? '')?.has(id);
      batch.set(ref, { ...doc, ...(exists && { editedUid: me, updatedAt: Date.now() }) });
      if (before && before.groupId !== gid && !whole.has(before.groupId)) batch.update(this.expenseRef(before.groupId, id), { deleted: true, moved: true, editedUid: me });
    }
    batch.commit().catch((error) => this.fail(error));
  }

  remove(batch, gid, pid) {
    const { F } = this;
    const p = this.groups.get(gid).people[pid];
    const uid = p?.uid;
    batch.update(this.ref('groups', gid), {
      members: F.arrayRemove(pid), ...(uid && { uids: F.arrayRemove(uid), [`people.${pid}`]: { name: p.name, uid: null, was: uid } }),
    });
  }

  leave(gid) {
    const batch = this.F.writeBatch(this.db);
    this.remove(batch, gid, this.pid('me', gid));
    return batch.commit();
  }

  /** Adds repeats that have fallen due, in a transaction so two members never both add them. */
  advance(gid) {
    const today = new Date().toLocaleDateString('sv');
    for (const [id, e] of this.expenses.get(gid)) {
      if (!e.repeat || e.deleted || this.advancing.has(id) || !repeatsDue(e, today).length) continue;
      this.advancing.add(id);
      this.F.runTransaction(this.db, async (tx) => {
        const ref = this.expenseRef(gid, id);
        const now = (await tx.get(ref)).data();
        if (!now?.repeat || now.deleted) return;
        const copies = repeatsDue(now, today).slice(0, 200);
        if (!copies.length) return;
        tx.update(ref, { repeat: null });
        for (const { id: copyId, editedUid, updatedAt, ...copy } of copies) tx.set(this.expenseRef(gid, copyId), plain({ ...copy, createdUid: this.user.uid, auto: true }));
      }).catch(() => {}).finally(() => this.advancing.delete(id)); // the next load tries again
    }
  }

  // ---------- invites ----------
  /** Makes or refreshes a group's invite and returns its code. */
  async invite(gid, { reset = false } = {}) {
    const g = this.groups.get(gid);
    const batch = this.F.writeBatch(this.db);
    let code = g.invite;
    if (code && reset) { batch.delete(this.ref('invites', code)); code = null; }
    if (!code) {
      code = newId() + newId() + newId();
      batch.update(this.ref('groups', gid), { invite: code });
    }
    const open = Object.fromEntries(g.members.filter((pid) => g.people[pid] && !g.people[pid].uid).map((pid) => [pid, g.people[pid].name]));
    batch.set(this.ref('invites', code), { gid, group: g.name, by: this.profile.name, open });
    await batch.commit();
    return code;
  }

  async openInvite(code) {
    if (!/^[a-z0-9]{20,40}$/.test(code)) return null;
    const snap = await this.F.getDoc(this.ref('invites', code));
    return snap.exists() ? { ...snap.data(), member: this.groups.has(snap.data().gid) } : null;
  }

  async join(code, gid, claim) {
    const { F } = this;
    const pid = claim || this.profile.pid;
    await F.updateDoc(this.ref('groups', gid), {
      uids: F.arrayUnion(this.user.uid), members: F.arrayUnion(pid), joinCode: code, joinPid: pid, [`people.${pid}`]: { name: this.profile.name, uid: this.user.uid },
    });
    const g = (await F.getDoc(this.ref('groups', gid))).data();
    const open = Object.fromEntries(g.members.filter((p) => g.people[p] && !g.people[p].uid).map((p) => [p, g.people[p].name]));
    await F.updateDoc(this.ref('invites', code), { open }).catch(() => {});
  }

  /** Copies a backup, or data from before signing in, into this account as new groups. */
  async add(data) {
    const { F } = this;
    const me = this.user.uid;
    const ids = new Map(data.people.map((p) => [p.id, p.id === data.me ? this.profile.pid : newId()]));
    const gids = new Map(data.groups.map((g) => [g.id, newId() + newId()]));
    const f = (p) => ids.get(p);
    const name = (id) => (id === data.me ? this.profile.name : data.people.find((p) => p.id === id).name);
    const writes = [[this.ref('users', me), { friends: Object.fromEntries(data.people.filter((p) => p.id !== data.me).map((p) => [f(p.id), p.name])) }, { merge: true }]];
    for (const g of data.groups) {
      const inside = new Set([data.me, ...g.members, ...data.expenses.filter((e) => e.groupId === g.id).flatMap((e) => [...Object.keys(e.paid), ...Object.keys(e.shares), ...e.split.participants])]);
      writes.push([this.ref('groups', gids.get(g.id)), {
        name: g.name.slice(0, 60) || 'Group', type: g.type ?? 'other', currency: g.currency, simplify: Boolean(g.simplify), createdAt: Date.now(), uids: [me], members: g.members.map(f),
        people: Object.fromEntries([...inside].map((id) => [f(id), { name: name(id), uid: id === data.me ? me : null }])),
      }, {}]);
    }
    for (const e of data.expenses) {
      const { id, groupId, createdBy, editedBy, ...rest } = translate(e, f);
      const doc = { ...rest, description: e.description.slice(0, 120), comments: e.comments.map(({ by, uid, ...c }) => c), createdUid: me };
      writes.push([this.expenseRef(groupId && gids.get(groupId), newId() + newId()), plain(doc), {}]);
    }
    // Groups first: an expense is only accepted once its group exists.
    const size = 1 + data.groups.length;
    const chunks = [writes.slice(0, size)];
    for (let i = size; i < writes.length; i += 300) chunks.push(writes.slice(i, i + 300));
    for (const chunk of chunks) {
      const batch = F.writeBatch(this.db);
      for (const [ref, doc, options] of chunk) batch.set(ref, doc, options);
      await batch.commit();
    }
  }
}
