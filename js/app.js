import { CURRENCIES, format, parse, toDecimal } from './money.js';
import {
  allDebts, computeShares, convert, debts, diff, emptyState, friendBalances, hasOpenBalance, live, revert, runRecurring, uid, validate, ymd, REPEATS,
} from './model.js';
import { store } from './store.js';
import { openCloud } from './cloud.js';
import { emulators, firebaseConfig } from './config.js';
import { hasSample, onlySample, sampleState } from './sample.js';
import { CATEGORIES, guessCategory, html, icon } from './ui.js';

const $ = (selector, root = document) => root.querySelector(selector);
const app = $('#app');
const modal = $('#modal');
const today = () => ymd(new Date());

const loaded = store.load();
// The sample used to be saved like real data, which left people unable to get back out.
if (loaded.state && onlySample(loaded.state)) { store.clear(); loaded.state = null; }
let sampling = !loaded.state && document.documentElement.dataset.demo !== undefined; // looking at the sample, which is never saved
let state = loaded.state ?? (sampling ? sampleState() : emptyState());
let draft = null; // the expense or payment being written
let undo = null; // takes back the last undoable change
let cloud = null; // set once sign-in is available
let online = false; // signed in, so state comes from the account
let busy = Boolean(firebaseConfig); // the loading screen is up
let invite = null; // the opened invite, or { missing: true }
let filter = { text: '', category: '' };
let groupTab = 'expenses';
let insightCurrency = '';

// ---------- small helpers ----------
const person = (id) => state.people.find((p) => p.id === id);
const name = (id) => (id === state.me ? 'You' : person(id)?.name ?? 'Someone');
const lower = (id) => (id === state.me ? 'you' : name(id));
const group = (id) => state.groups.find((g) => g.id === id);
const expense = (id) => state.expenses.find((e) => e.id === id);
const friends = () => state.people.filter((p) => p.id !== state.me);
const verb = (id, you, they) => (id === state.me ? you : they);
const clean = (s) => String(s ?? '').trim();
/** In an account, history comes from the expenses: who added each one, and its latest change. */
const history = () => (!online ? state.activity : state.expenses.flatMap((e) => {
  const what = e.kind === 'payment' ? `a payment: ${paymentText(Object.keys(e.paid)[0], Object.keys(e.shares)[0], e.amount, e.currency)}` : `“${e.description}”, ${format(e.amount, e.currency)}`;
  const added = { type: e.auto ? 'Repeated' : `${name(e.createdBy)} added`, what, at: e.createdAt };
  if (!e.updatedAt) return [{ ...added, expenseId: e.id }];
  return [added, { type: `${name(e.editedBy)} ${e.deleted ? 'deleted' : 'edited'}`, what, at: e.updatedAt, expenseId: e.id }];
}).sort((a, b) => b.at - a.at).slice(0, 200));
const longDate = (d) => {
  const [y, m, day] = d.split('-').map(Number);
  return new Date(y, m - 1, day).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
};
const monthName = (d) => new Date(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
const tone = (v) => (v > 0 ? 'pos' : v < 0 ? 'neg' : 'zero');
const byDate = (a, b) => (a.date === b.date ? b.createdAt - a.createdAt : a.date < b.date ? 1 : -1);
const avatar = (id) => {
  const n = id === state.me ? person(id).name : name(id);
  const initials = n.split(/\s+/).map((w) => [...w][0] ?? '').slice(0, 2).join('').toUpperCase();
  return html`<span class="av av${state.people.findIndex((p) => p.id === id) % 5}" aria-hidden="true">${initials}</span>`;
};
const options = (list, selected) => list.map(([value, label]) => html`<option value="${value}" ${value === selected ? html`selected` : ''}>${label}</option>`);
const currencyOptions = (selected) => options(CURRENCIES.map((c) => [c, c]), selected);
const amounts = (map) => Object.entries(map ?? {}).filter(([, v]) => v);

/** "Maya owes you €20.00" as text, for one friend and any number of currencies. */
const balanceLines = (map) => {
  const list = amounts(map);
  if (!list.length) return html`<span class="zero">Settled up</span>`;
  return list.map(([c, v]) => html`<span class="line ${tone(v)}">${v > 0 ? 'owes you' : 'you owe'} <b>${format(Math.abs(v), c)}</b></span>`);
};

// ---------- saving ----------
function toast(message, undoable = false) {
  const el = $('#toast');
  el.innerHTML = html`<span>${message}</span>${undoable ? html`<button data-do="undo">Undo</button>` : ''}`;
  el.classList.add('on');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove('on'), undoable ? 9000 : 4500);
}

function commit(change, { message, undoable = false } = {}) {
  const before = structuredClone(state);
  change();
  const changes = online && diff(before, state);
  undo = !undoable ? null : online ? () => revert(state, changes) : () => { state = before; };
  const saved = sampling || (online ? (cloud.save(changes, state), true) : store.save(state));
  render();
  if (!saved) toast('This browser isn’t letting the site save. Export a backup from Settings before you close it.');
  else if (message) toast(message, undoable);
}

/** Accounts add repeats themselves, so that two members never both do it. */
const addRepeats = () => (online ? [] : runRecurring(state, today()));

const log = (type, what, extra = {}) => {
  if (online) return; // shared history is read from the expenses themselves
  state.activity.unshift({ id: uid(), at: Date.now(), type, what, ...extra });
  state.activity.length = Math.min(state.activity.length, 500);
};

// ---------- pieces ----------
function expenseRow(e) {
  const mine = (e.paid[state.me] ?? 0) - (e.shares[state.me] ?? 0);
  const payers = Object.keys(e.paid).filter((id) => e.paid[id]);
  const [y, m, d] = e.date.split('-').map(Number);
  const day = new Date(y, m - 1, d);
  const involved = state.me in e.shares || state.me in e.paid;
  const paid = payers.length > 1 ? `${payers.length} people paid` : `${name(payers[0])} paid`;
  const receiver = Object.keys(e.shares)[0];
  return html`<li><button class="row" data-do="open-expense" data-id="${e.id}">
    <span class="day"><b>${d}</b>${day.toLocaleDateString(undefined, { month: 'short' })}</span>
    <span class="cat">${icon(e.kind === 'payment' ? 'payment' : e.category)}</span>
    <span class="what"><b>${e.kind === 'payment' ? `${name(payers[0])} paid ${lower(receiver)}` : e.description}${e.repeat ? icon('repeat') : ''}</b>
      <small>${e.kind === 'payment' ? 'Payment' : `${paid} ${format(e.amount, e.currency)}`}</small></span>
    <span class="mine">${e.kind === 'payment' ? html`<b>${format(e.amount, e.currency)}</b>`
    : !involved || !mine ? html`<small>${involved ? 'even' : 'not involved'}</small>`
      : html`<small>${mine > 0 ? 'you lent' : 'you borrowed'}</small><b class="${tone(mine)}">${format(Math.abs(mine), e.currency)}</b>`}</span>
  </button></li>`;
}

function expenseList(list, empty) {
  const text = filter.text.toLowerCase();
  const found = list.filter((e) => (!filter.category || (e.kind === 'expense' && e.category === filter.category))
    && (!text || `${e.description} ${e.notes} ${Object.keys({ ...e.paid, ...e.shares }).map((id) => person(id).name).join(' ')}`.toLowerCase().includes(text)))
    .sort(byDate);
  if (!list.length) return empty;
  if (!found.length) return html`<p class="empty">No expenses match that search.</p>`;
  const months = new Map();
  for (const e of found) {
    const key = e.date.slice(0, 7);
    if (!months.has(key)) months.set(key, []);
    months.get(key).push(e);
  }
  return [...months.values()].map((items) => html`<h3 class="month">${monthName(items[0].date)}</h3><ul class="rows">${items.map(expenseRow)}</ul>`);
}

const filterBar = () => html`<div class="filters">
  <input type="search" id="filter-text" placeholder="Search expenses" aria-label="Search expenses" value="${filter.text}">
  <select id="filter-category" aria-label="Category">${options([['', 'All categories'], ...Object.entries(CATEGORIES)], filter.category)}</select></div>`;

/** Bars that grow right for money coming to you and left for money you owe. */
function balanceBars(balances) {
  const currencies = [...new Set(Object.values(balances).flatMap((b) => Object.keys(b)))];
  if (!currencies.length) return html`<p class="empty">Nobody owes anybody. Add an expense and the balance shows up here.</p>`;
  return currencies.map((c) => {
    const rows = Object.entries(balances).filter(([, b]) => b[c]).map(([id, b]) => [id, b[c]]).sort((a, b) => b[1] - a[1]);
    const max = Math.max(...rows.map(([, v]) => Math.abs(v)));
    return html`<div class="bars">${currencies.length > 1 ? html`<h3>${c}</h3>` : ''}${rows.map(([id, v]) => html`
      <a class="bar" href="#friend-${id}"><span class="who">${avatar(id)}<span>${name(id)}</span></span>
        <span class="track"><i class="${tone(v)}" style="width:${Math.max(1.5, (Math.abs(v) / max) * 50)}%"></i></span>
        <span class="val"><b>${format(Math.abs(v), c)}</b><small>${v > 0 ? 'owes you' : 'you owe'}</small></span></a>`)}</div>`;
  });
}

function magnitudeBars(rows, currency) {
  const max = Math.max(...rows.map((r) => r.value), 1);
  return html`<div class="mag">${rows.map((r) => html`<div title="${r.label}: ${format(r.value, currency)}"><span>${r.icon ? icon(r.icon) : ''}${r.label}</span>
    <span class="magtrack"><i style="width:${(r.value / max) * 100}%"></i></span><b>${format(r.value, currency)}</b></div>`)}</div>`;
}

const head = (title, sub, actions = '') => html`<header class="page"><div><h1>${title}</h1>${sub ? html`<p>${sub}</p>` : ''}</div><div class="actions">${actions}</div></header>`;
const addButton = (attrs = '') => html`<button class="btn add" data-do="add-expense" ${attrs}>${icon('plus')}Add expense</button>`;

const groupCard = (g) => {
  const mine = {};
  for (const d of debts(state, g.id)) {
    if (d.to === state.me) mine[d.currency] = (mine[d.currency] ?? 0) + d.amount;
    if (d.from === state.me) mine[d.currency] = (mine[d.currency] ?? 0) - d.amount;
  }
  return html`<a class="card" href="#group-${g.id}"><span class="cat">${icon(g.type)}</span><span><b>${g.name}</b><small>${g.members.length} people</small></span>
    <span class="end">${amounts(mine).length ? amounts(mine).map(([c, v]) => html`<span class="line ${tone(v)}">${v > 0 ? 'you’re owed' : 'you owe'} <b>${format(Math.abs(v), c)}</b></span>`) : html`<span class="zero">Settled up</span>`}</span></a>`;
};

/** Data entered here before signing in, unless it's only the sample. */
const localData = () => {
  const { state: saved } = online ? store.load() : {};
  return saved?.ready && !saved.expenses.some((e) => e.id === 'sample1') && (saved.expenses.length || saved.groups.length) ? saved : null;
};
const moveOffer = () => {
  const saved = localData();
  return saved ? html`<section class="panel"><h2>Bring in your earlier expenses</h2><p>This browser has ${saved.expenses.length} expenses and ${saved.groups.length} groups from before you signed in.</p><button class="btn primary" data-do="move">Add them to my account</button></section>` : '';
};

// ---------- screens ----------
const screens = {
  home() {
    const balances = friendBalances(state);
    const totals = {};
    for (const b of Object.values(balances)) {
      for (const [c, v] of Object.entries(b)) {
        const t = (totals[c] ??= { net: 0, owed: 0, owe: 0 });
        t.net += v;
        if (v > 0) t.owed += v; else t.owe -= v;
      }
    }
    const list = Object.entries(totals);
    return html`<section class="hero"><div>
      <h1>${!list.length ? 'You’re all settled up' : 'Your balance'}</h1>
      ${list.map(([c, t]) => html`<div class="total"><strong>${t.net < 0 ? '−' : t.net > 0 ? '+' : ''}${format(Math.abs(t.net), c)}</strong>
        <span>${format(t.owed, c)} coming to you<br>${format(t.owe, c)} to pay</span></div>`)}</div>
      <div class="actions">${addButton()}<button class="btn ghost" data-do="settle">Settle up</button></div></section>
    ${moveOffer()}<section><h2>Who owes whom</h2>${balanceBars(balances)}</section>
    <div class="cols"><section><h2>Groups</h2><div class="cards">${state.groups.map(groupCard)}</div>
      <button class="btn" data-do="edit-group">${icon('plus')}New group</button></section>
    <section><h2>Latest expenses</h2><ul class="rows">${live(state).sort(byDate).slice(0, 6).map(expenseRow)}</ul>
      ${live(state).length ? html`<a class="more" href="#expenses">See all expenses</a>` : html`<p class="empty">No expenses yet.</p>`}</section></div>`;
  },

  groups: () => html`${head('Groups', 'Trips, households and anything else you share.', html`<button class="btn primary" data-do="edit-group">${icon('plus')}New group</button>`)}
    <div class="cards">${state.groups.map(groupCard)}</div>${state.groups.length ? '' : html`<p class="empty">Make a group for a trip or a home, then add the people in it.</p>`}`,

  friends() {
    const balances = friendBalances(state);
    return html`${head('Friends', 'Balances across every group and shared expense.', html`<button class="btn primary" data-do="edit-friend">${icon('plus')}Add friend</button>`)}
      <div class="cards">${friends().map((p) => html`<a class="card" href="#friend-${p.id}">${avatar(p.id)}<b>${p.name}</b><span class="end">${balanceLines(balances[p.id])}</span></a>`)}</div>
      ${friends().length ? '' : html`<p class="empty">Add the people you share costs with. They don’t need an account.</p>`}`;
  },

  expenses: () => html`${head('All expenses', '', addButton())}${filterBar()}<div id="list">${listFor()}</div>`,

  group(id) {
    const g = group(id);
    if (!g) return html`${head('Group not found', 'It may have been deleted.')}<a class="btn" href="#groups">See your groups</a>`;
    const tabs = { expenses: 'Expenses', balances: 'Balances', totals: 'Totals' };
    return html`${head(g.name, g.members.map((m) => (m === state.me ? 'You' : name(m))).join(', '), html`${addButton(html`data-group="${id}"`)}
      <button class="btn" data-do="settle" data-group="${id}">Settle up</button>${online ? html`<button class="btn" data-do="invite" data-id="${id}">Invite</button>` : ''}<button class="btn" data-do="edit-group" data-id="${id}">Edit group</button>`)}
      <nav class="tabs" aria-label="Group">${Object.entries(tabs).map(([k, label]) => html`<button data-do="tab" data-tab="${k}" aria-pressed="${k === groupTab}">${label}</button>`)}</nav>
      ${groupTabs[groupTab](g)}`;
  },

  friend(id) {
    const p = person(id);
    if (!p || id === state.me) return html`${head('Friend not found', 'They may have been removed.')}<a class="btn" href="#friends">See your friends</a>`;
    const lines = allDebts(state).filter((d) => [d.from, d.to].includes(id) && [d.from, d.to].includes(state.me));
    return html`${head(p.name, balanceLines(friendBalances(state)[id]), html`${addButton(html`data-friend="${id}"`)}
      ${lines.length ? html`<button class="btn" data-do="settle-all" data-id="${id}">Settle everything</button>` : html`<button class="btn" data-do="settle" data-friend="${id}">Record payment</button>`}
      <button class="btn" data-do="edit-friend" data-id="${id}">Edit</button>`)}
      ${lines.length ? html`<section><h2>Where it comes from</h2><ul class="plain">${lines.map((d) => debtLine(d, d.groupId ? group(d.groupId).name : 'Outside groups'))}</ul></section>` : ''}
      <section><h2>Shared expenses</h2>${filterBar()}<div id="list">${listFor()}</div></section>`;
  },

  activity: () => html`${head('Activity', 'Everything that changed, newest first.')}
    ${history().length ? html`<ul class="plain">${history().map((a) => {
    const e = a.expenseId && expense(a.expenseId);
    return html`<li><span><b>${a.type}</b> ${a.what}<small>${new Date(a.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</small></span>
      ${e ? (e.deleted ? html`<button class="btn small" data-do="restore" data-id="${e.id}">Restore</button>` : html`<button class="btn small" data-do="open-expense" data-id="${e.id}">Open</button>`) : ''}</li>`;
  })}</ul>` : html`<p class="empty">Changes you make will be listed here.</p>`}`,

  insights() {
    const mine = live(state).filter((e) => e.kind === 'expense' && e.shares[state.me]);
    const currencies = [...new Set(mine.map((e) => e.currency))].sort();
    if (!currencies.length) return html`${head('Insights', 'Your own share of what gets spent.')}<p class="empty">Add an expense to see where your money goes.</p>`;
    if (!currencies.includes(insightCurrency)) insightCurrency = currencies.includes(state.currency) ? state.currency : currencies[0];
    const list = mine.filter((e) => e.currency === insightCurrency);
    const months = {};
    for (const e of list) months[e.date.slice(0, 7)] = (months[e.date.slice(0, 7)] ?? 0) + e.shares[state.me];
    return html`${head('Insights', 'Your own share of what gets spent, not what you paid up front.', currencies.length > 1 ? html`<label class="inline">Currency <select id="insight-currency">${options(currencies.map((c) => [c, c]), insightCurrency)}</select></label>` : '')}
      <div class="figure"><strong>${format(list.reduce((a, e) => a + e.shares[state.me], 0), insightCurrency)}</strong><span>your share of ${list.length} ${list.length === 1 ? 'expense' : 'expenses'}</span></div>
      <div class="cols"><section><h2>By category</h2>${magnitudeBars(byCategory(list, (e) => e.shares[state.me]), insightCurrency)}</section>
      <section><h2>By month</h2>${magnitudeBars(Object.entries(months).sort().reverse().slice(0, 12).map(([m, value]) => ({ label: monthName(m), value })), insightCurrency)}</section></div>`;
  },

  join() {
    if (!online) return html`${head('Sign in to join', 'This link opens a shared group. Sign in to see it.')}${cloud ? html`<button class="btn primary" data-do="sign-in">Sign in with Google</button>` : ''}`;
    if (!invite?.gid && !invite?.missing) return html`${head('Opening the invite')}`;
    if (invite.missing) return html`${head('This invite doesn’t work', 'It may have been reset. Ask for a new link.')}<a class="btn" href="#home">Go to overview</a>`;
    return html`${head(`Join ${invite.group}`, `${invite.by} invited you. You’ll see every expense in the group.`)}
      <form data-submit="join" class="panel"><fieldset><legend>Which one are you?</legend>${Object.entries(invite.open).map(([pid, n]) => html`<label class="split"><span><input type="radio" name="claim" value="${pid}" required>${n}</span></label>`)}
      <label class="split"><span><input type="radio" name="claim" value="" required ${Object.keys(invite.open).length ? '' : html`checked`}>I’m not listed, add me</span></label></fieldset><button class="btn primary">Join group</button></form>`;
  },

  preferences: () => html`${head('Settings')}
    <form data-submit="profile" class="panel"><h2>You</h2><div class="two"><label>Your name<input id="my-name" value="${person(state.me).name}" required maxlength="40"></label>
      <label>Usual currency<select id="my-currency">${currencyOptions(state.currency)}</select></label></div><button class="btn primary">Save</button></form>
    ${online ? html`<section class="panel"><h2>Account</h2><p>Signed in as ${cloud.user.displayName || person(state.me).name}. Groups are visible to the people who have joined them. Expenses outside a group are visible only to you.</p><button class="btn" data-do="sign-out">Sign out</button></section>`
    : cloud ? html`<section class="panel"><h2>Share with friends</h2><p>Sign in to use the same groups from any device and invite the people in them.</p><button class="btn primary" data-do="sign-in">Sign in with Google</button></section>` : ''}
    ${moveOffer()}
    <section class="panel"><h2>Backup</h2><p>${online ? 'Your expenses are saved to your account. A backup file is an extra copy of what you can see. Restoring one adds its contents as new groups.' : 'Your expenses are stored only in this browser. Clearing its data erases them, so keep a backup file, and use it to move to another device.'}
      ${state.lastBackup ? `Last backup: ${new Date(state.lastBackup).toLocaleDateString(undefined, { dateStyle: 'medium' })}.` : 'You haven’t made a backup yet.'}</p>
      <div class="actions"><button class="btn primary" data-do="export">Download backup</button><button class="btn" data-do="import">Restore backup</button><button class="btn" data-do="csv">Download CSV</button></div>
      <input type="file" id="import-file" accept=".json,application/json" hidden></section>
    ${online || sampling ? '' : html`<section class="panel"><h2>Start over</h2><p>Erases every friend, group and expense in this browser.</p><button class="btn danger" data-do="erase">Erase everything</button></section>`}
    <nav class="mobile-links"><a href="#expenses">All expenses</a><a href="#activity">Activity</a><a href="#insights">Insights</a></nav>`,
};

const byCategory = (list, value) => {
  const out = {};
  for (const e of list) out[e.category] = (out[e.category] ?? 0) + value(e);
  return Object.entries(out).sort((a, b) => b[1] - a[1]).map(([c, v]) => ({ label: CATEGORIES[c] ?? 'Other', icon: c, value: v }));
};

const debtLine = (d, where) => html`<li><span>${avatar(d.from)}<span><b>${name(d.from)}</b> ${verb(d.from, 'owe', 'owes')} <b>${lower(d.to)}</b> ${format(d.amount, d.currency)}${where ? html`<small>${where}</small>` : ''}</span></span>
  <button class="btn small" data-do="settle" data-group="${d.groupId ?? ''}" data-from="${d.from}" data-to="${d.to}" data-amount="${d.amount}" data-currency="${d.currency}">Settle</button></li>`;

const groupTabs = {
  expenses: (g) => html`${filterBar()}<div id="list">${listFor(g.id)}</div>`,
  balances(g) {
    const list = debts(state, g.id);
    return html`<section>${list.length ? html`<ul class="plain">${list.map((d) => debtLine(d))}</ul>` : html`<p class="empty">Everyone in this group is settled up.</p>`}
      <label class="check"><input type="checkbox" id="simplify" data-id="${g.id}" ${g.simplify ? html`checked` : ''}><span><b>Simplify debts</b><small>Combines debts so the group settles with fewer payments. Nobody’s total changes.</small></span></label></section>`;
  },
  totals(g) {
    const list = live(state).filter((e) => e.groupId === g.id && e.kind === 'expense');
    if (!list.length) return html`<p class="empty">Totals appear after the first expense.</p>`;
    return [...new Set(list.map((e) => e.currency))].map((c) => {
      const items = list.filter((e) => e.currency === c);
      const add = (key, id) => items.reduce((a, e) => a + (e[key][id] ?? 0), 0);
      const ids = [...new Set([...g.members, ...items.flatMap((e) => [...Object.keys(e.paid), ...Object.keys(e.shares)])])];
      return html`<section><div class="figure"><strong>${format(items.reduce((a, e) => a + e.amount, 0), c)}</strong><span>spent by the group</span></div>
        <div class="cols"><div><h2>By category</h2>${magnitudeBars(byCategory(items, (e) => e.amount), c)}</div>
        <div><h2>By person</h2><table><thead><tr><th>Person</th><th>Paid</th><th>Share</th></tr></thead><tbody>${ids.map((id) => html`<tr><td>${name(id)}</td><td>${format(add('paid', id), c)}</td><td>${format(add('shares', id), c)}</td></tr>`)}</tbody></table></div></div></section>`;
    });
  },
};

function route() {
  const [view, id] = (location.hash.slice(1) || 'home').split('-');
  return screens[view] ? { view, id } : { view: 'home' };
}

function listFor() {
  const { view, id } = route();
  let list = live(state);
  let empty = html`<p class="empty">No expenses yet. Add the first one and it’s split straight away.</p>`;
  if (view === 'group') list = list.filter((e) => e.groupId === id);
  if (view === 'friend') {
    list = list.filter((e) => [id, state.me].every((p) => p in e.paid || p in e.shares));
    empty = html`<p class="empty">You haven’t shared an expense with ${name(id)} yet.</p>`;
  }
  return expenseList(list, empty);
}

const credit = html`<footer class="credit">Developed by: A.A Jalbani</footer>`;

const sampleBar = () => (sampling ? html`<div class="sample-bar"><p><b>You’re looking at sample data.</b> Changes you make here aren’t kept.</p><button class="btn" data-do="exit-sample">Exit sample</button></div>`
  : !online && hasSample(state) ? html`<div class="sample-bar"><p><b>This browser has sample data mixed with your own entries.</b> Going back to the home page erases both.</p><button class="btn" data-do="erase">Erase and go back</button></div>` : '');

const loading = () => html`<main class="welcome"><div><img src="icon.svg" alt="" width="56" height="56"><h1>Tallyroam</h1><p>${busy === 'offline' ? 'You’re offline. Connect to the internet to open your account on this device.' : 'Loading your expenses.'}</p>${credit}</div></main>`;

function welcome() {
  if (cloud && !online) {
    const joining = route().view === 'join';
    return html`<main class="welcome"><div><img src="icon.svg" alt="" width="56" height="56"><h1>Tallyroam</h1><p>${joining ? 'You’ve been invited to a shared group. Sign in to join it.' : 'Split trip and household costs, and always know who owes whom.'}</p>
      <div class="stack"><button class="btn add" data-do="sign-in">Sign in with Google</button>${joining ? '' : html`<button class="btn ghost" data-do="sample">Look around with sample data</button>`}</div>
      <p class="fine">Only people in a group can see it. Your email address isn’t shown to them.</p>${credit}</div></main>`;
  }
  return html`<main class="welcome"><div><img src="icon.svg" alt="" width="56" height="56"><h1>Tallyroam</h1><p>Split trip and household costs, and always know who owes whom.</p>
    <form data-submit="start"><label>Your name<input id="start-name" value="${online ? cloud.user.displayName?.slice(0, 40) ?? '' : ''}" required maxlength="40" autocomplete="given-name"></label>
    <label>Usual currency<select id="start-currency">${currencyOptions(state.currency)}</select></label>
    <button class="btn add">Start tracking</button>${online ? '' : html`<button type="button" class="btn ghost" data-do="sample">Look around with sample data</button>
    <button type="button" class="btn ghost" data-do="import">Restore a backup</button><input type="file" id="import-file" accept=".json,application/json" hidden>`}</form>
    <p class="fine">${online ? 'This is the name people in your groups will see.' : 'Everything stays in this browser. There’s no account and nothing is uploaded.'}</p>${credit}</div></main>`;
}

function render() {
  if (busy) { app.innerHTML = loading(); return; }
  if (!state.ready) { app.innerHTML = welcome(); return; }
  const { view, id } = route();
  const link = (href, ic, label, extra = '') => html`<a href="#${href}" class="${extra}" ${href === (id ? `${view}-${id}` : view) ? html`aria-current="page"` : ''}>${ic}<span>${label}</span></a>`;
  app.innerHTML = html`<aside><a class="brand" href="#home"><img src="icon.svg" alt="" width="30" height="30">Tallyroam</a>
    <nav aria-label="Main">${link('home', icon('home'), 'Overview')}${link('groups', icon('people'), 'Groups', 'mob')}${link('friends', icon('person'), 'Friends', 'mob')}
      ${link('expenses', icon('list'), 'All expenses', 'desk')}${link('activity', icon('clock'), 'Activity', 'desk')}${link('insights', icon('chart'), 'Insights', 'desk')}${link('preferences', icon('gear'), 'Settings')}</nav>
    <div class="desk side"><h2>Groups <button data-do="edit-group" aria-label="New group">${icon('plus')}</button></h2>${state.groups.map((g) => link(`group-${g.id}`, icon(g.type), g.name))}
      <h2>Friends <button data-do="edit-friend" aria-label="Add friend">${icon('plus')}</button></h2>${friends().map((p) => link(`friend-${p.id}`, icon('person'), p.name))}</div></aside>
    <main id="main">${sampleBar()}${screens[view](id)}${credit}</main>`;
}

// ---------- dialogs ----------
function openModal(title, body) {
  modal.innerHTML = html`<header><h2 id="modal-title">${title}</h2><button class="iconbtn" data-do="close" aria-label="Close">${icon('close')}</button></header>${body}`;
  if (!modal.open) modal.showModal();
}
const closeModal = () => { draft = null; modal.close(); };
modal.addEventListener('close', () => { draft = null; });

let confirmed = null;
function ask(title, text, label, action) {
  confirmed = action;
  openModal(title, html`<div class="body"><p>${text}</p></div><footer><button class="btn" data-do="close">Cancel</button><button class="btn danger" data-do="confirm">${label}</button></footer>`);
}
const say = (message) => { const el = $('#form-error'); if (el) el.textContent = message; };
const errorLine = html`<p id="form-error" class="error" role="alert"></p>`;

// ---------- expense form ----------
const METHOD_NAMES = { equal: 'Equally', exact: 'Amounts', percent: 'Percent', shares: 'Shares', adjust: 'Adjust' };
const METHOD_HELP = {
  equal: 'Untick anyone who wasn’t part of it.', exact: 'Enter what each person owes.', percent: 'Percentages must add up to 100.',
  shares: 'Two shares pay twice as much as one. Good for couples or extra nights.', adjust: 'Enter what someone owes on top of an equal split.',
};

function startExpense({ id, groupId = null, friendId } = {}) {
  const e = id && expense(id);
  if (e) {
    const payers = Object.keys(e.paid).filter((p) => e.paid[p]);
    draft = {
      id, groupId: e.groupId, description: e.description, amount: toDecimal(e.amount, e.currency), currency: e.currency, date: e.date, category: e.category, touched: true,
      payer: payers.length > 1 ? '*' : payers[0], payers: Object.fromEntries(payers.map((p) => [p, toDecimal(e.paid[p], e.currency)])),
      method: e.split.method, on: [...e.split.participants], values: { ...e.split.values }, extra: [...new Set([...Object.keys(e.paid), ...Object.keys(e.shares)])],
      repeat: e.repeat?.every ?? '', notes: e.notes ?? '',
    };
  } else {
    const g = group(groupId);
    draft = {
      groupId: g ? g.id : null, description: '', amount: '', currency: g?.currency ?? state.currency, date: today(), category: 'other', touched: false,
      payer: state.me, payers: {}, method: 'equal', on: g ? [...g.members] : [state.me, ...(friendId ? [friendId] : [])], values: {}, extra: [], repeat: '', notes: '',
    };
  }
  drawExpense();
}

/** Everyone who can appear on the form, including past members on an older expense. */
const draftPeople = () => {
  const base = draft.groupId ? group(draft.groupId).members : state.people.map((p) => p.id);
  return [...new Set([...base, ...draft.extra])];
};

function drawExpense() {
  const focus = document.activeElement?.id;
  const scroll = $('.body', modal)?.scrollTop ?? 0;
  const d = draft;
  const people = draftPeople();
  const field = { exact: '0.00', percent: '%', shares: '0', adjust: '+0.00' }[d.method];
  openModal(d.id ? 'Edit expense' : 'Add an expense', html`<form data-submit="expense" novalidate><div class="body">
    <label>What was it for?<input id="d-description" data-field="description" value="${d.description}" maxlength="120" placeholder="Dinner, taxi, tickets" autocomplete="off"></label>
    <div class="money"><label>Amount<input id="d-amount" data-field="amount" class="big" inputmode="decimal" value="${d.amount}" placeholder="0.00" autocomplete="off"></label>
      <label>Currency<select id="d-currency" data-field="currency">${currencyOptions(d.currency)}</select></label></div>
    <div class="two"><label>Group<select id="d-group" data-redraw="group">${options([['', 'No group'], ...state.groups.map((g) => [g.id, g.name])], d.groupId ?? '')}</select></label>
      <label>Paid by<select id="d-payer" data-redraw="payer">${options([...people.map((p) => [p, name(p)]), ['*', 'Several people']], d.payer)}</select></label></div>
    ${online && !d.groupId ? html`<p class="help">Only you can see expenses outside a group. To share this one, choose a group.</p>` : ''}
    ${d.payer === '*' ? html`<fieldset><legend>Who paid what</legend>${people.map((p) => html`<label class="split"><span>${avatar(p)}${name(p)}</span><input id="p-${p}" data-payer="${p}" inputmode="decimal" placeholder="0.00" value="${d.payers[p] ?? ''}"></label>`)}<p id="payer-status" class="status"></p></fieldset>` : ''}
    <fieldset><legend>Split</legend><div class="seg">${Object.entries(METHOD_NAMES).map(([k, label]) => html`<button type="button" id="m-${k}" data-do="method" data-method="${k}" aria-pressed="${k === d.method}">${label}</button>`)}</div>
      <p class="help">${METHOD_HELP[d.method]}</p>
      ${people.map((p) => html`<div class="split"><label><input type="checkbox" id="o-${p}" data-on="${p}" ${d.on.includes(p) ? html`checked` : ''}>${avatar(p)}${name(p)}</label>
        ${d.method !== 'equal' && d.on.includes(p) ? html`<input id="v-${p}" data-value="${p}" inputmode="decimal" aria-label="${name(p)}: ${METHOD_NAMES[d.method]}" placeholder="${field}" value="${d.values[p] ?? ''}">` : ''}
        <output id="s-${p}"></output></div>`)}
      ${!d.groupId && !friends().length ? html`<p class="help">Add a friend or make a group first, so there’s someone to split with.</p>` : ''}
      <p id="split-status" class="status" role="status"></p></fieldset>
    <div class="two"><label>Date<input type="date" id="d-date" data-field="date" value="${d.date}"></label>
      <label>Category<select id="d-category" data-field="category">${options(Object.entries(CATEGORIES), d.category)}</select></label>
      <label>Repeats<select id="d-repeat" data-field="repeat">${options([['', 'Never'], ...REPEATS.map((r) => [r, r[0].toUpperCase() + r.slice(1)])], d.repeat)}</select></label></div>
    <label>Notes<textarea id="d-notes" data-field="notes" rows="2" maxlength="1000">${d.notes}</textarea></label></div>
    <footer>${errorLine}<button type="button" class="btn" data-do="close">Cancel</button><button class="btn primary">Save expense</button></footer></form>`);
  $('.body', modal).scrollTop = scroll;
  if (focus && focus !== 'modal') document.getElementById(focus)?.focus();
  if (!focus?.match(/^[a-z]-/)) $('#d-description').focus();
  updateSplit();
}

const draftSplit = () => ({
  method: draft.method, participants: draftPeople().filter((p) => draft.on.includes(p)),
  values: Object.fromEntries(Object.entries(draft.values).filter(([p]) => draft.on.includes(p))),
});

function draftPaid(amount) {
  if (draft.payer !== '*') return { paid: { [draft.payer]: amount } };
  const list = draftPeople().map((p) => [p, clean(draft.payers[p]) ? parse(draft.payers[p], draft.currency) : 0]);
  if (list.some(([, v]) => v === null || v < 0)) return { error: 'One of the paid amounts isn’t valid.' };
  const left = amount - list.reduce((a, [, v]) => a + v, 0);
  if (left) return { error: left > 0 ? `${format(left, draft.currency)} still to assign to a payer.` : `Payers are ${format(-left, draft.currency)} over the total.` };
  return { paid: Object.fromEntries(list.filter(([, v]) => v)) };
}

function splitMessage(r) {
  if (r.error === 'mismatch') return r.left > 0 ? `${format(r.left, draft.currency)} left to assign.` : `${format(-r.left, draft.currency)} over the total.`;
  if (r.error === 'percent') return r.left > 0 ? `${+r.left.toFixed(2)}% left to assign.` : `${+(-r.left).toFixed(2)}% over 100.`;
  return r.error;
}

function updateSplit() {
  const amount = parse(draft.amount, draft.currency);
  const result = amount > 0 ? computeShares(amount, draft.currency, draftSplit()) : null;
  for (const p of draftPeople()) $(`#s-${p}`).textContent = result?.shares?.[p] !== undefined ? format(result.shares[p], draft.currency) : '';
  $('#split-status').textContent = result?.error ? splitMessage(result) : '';
  if (draft.payer === '*') $('#payer-status').textContent = amount > 0 ? draftPaid(amount).error ?? 'Adds up.' : '';
}

function saveExpense() {
  const d = draft;
  const amount = parse(d.amount, d.currency);
  if (!clean(d.description)) return say('Say what the expense was for.');
  if (!(amount > 0)) return say(`Enter an amount above zero, in ${d.currency}.`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date)) return say('Choose a date.');
  const { paid, error } = draftPaid(amount);
  if (error) return say(error);
  const split = draftSplit();
  const result = computeShares(amount, d.currency, split);
  if (result.error) return say(splitMessage(result));
  const payerIds = Object.keys(paid);
  if (payerIds.length === 1 && split.participants.length === 1 && payerIds[0] === split.participants[0]) return say('Choose someone else to split this with.');
  const old = d.id && expense(d.id);
  const anchor = old?.repeat && old.date === d.date ? old.repeat.anchor : Number(d.date.slice(8));
  const next = {
    kind: 'expense', comments: [], createdAt: Date.now(), ...old, id: old?.id ?? uid(), groupId: d.groupId, description: clean(d.description), category: d.category, amount, currency: d.currency,
    date: d.date, paid, split, shares: result.shares, notes: clean(d.notes), repeat: d.repeat ? { every: d.repeat, anchor } : null,
  };
  if (old && (old.amount !== amount || old.currency !== d.currency)) delete next.original;
  closeModal();
  return commit(() => {
    const i = state.expenses.findIndex((e) => e.id === next.id);
    if (i < 0) state.expenses.push(next); else state.expenses[i] = next;
    log(old ? 'Edited' : 'Added', `“${next.description}”, ${format(amount, next.currency)}`, { expenseId: next.id });
    addRepeats();
  }, { message: old ? 'Expense updated' : 'Expense added', undoable: true });
}

function showExpense(id) {
  const e = expense(id);
  if (!e) return;
  const ids = [...new Set([...Object.keys(e.paid), ...Object.keys(e.shares)])];
  const pay = e.kind === 'payment';
  openModal(pay ? 'Payment' : e.description, html`<div class="body"><div class="figure"><strong>${format(e.amount, e.currency)}</strong>
    <span>${longDate(e.date)}<br>${e.groupId ? group(e.groupId)?.name : 'No group'}${pay ? '' : `, ${CATEGORIES[e.category] ?? 'Other'}`}</span></div>
    ${pay ? html`<p>${name(Object.keys(e.paid)[0])} paid ${lower(Object.keys(e.shares)[0])}.</p>` : html`<table><thead><tr><th>Person</th><th>Paid</th><th>Share</th></tr></thead><tbody>${ids.map((p) => html`<tr><td>${name(p)}</td><td>${e.paid[p] ? format(e.paid[p], e.currency) : ''}</td><td>${e.shares[p] ? format(e.shares[p], e.currency) : ''}</td></tr>`)}</tbody></table>`}
    ${e.repeat ? html`<p>Repeats ${e.repeat.every}.</p>` : ''}${e.original ? html`<p>Converted from ${format(e.original.amount, e.original.currency)}.</p>` : ''}${e.notes ? html`<p class="notes">${e.notes}</p>` : ''}
    <h3>Comments</h3>${e.comments.map((c) => html`<p class="comment">${c.text}<small>${c.by ? `${name(c.by)}, ` : ''}${new Date(c.at).toLocaleDateString(undefined, { dateStyle: 'medium' })}</small></p>`)}
    <form data-submit="comment" data-id="${id}" class="inline"><input id="c-text" aria-label="Comment" placeholder="Add a comment" maxlength="500" required><button class="btn">Post</button></form></div>
    <footer><button class="btn danger" data-do="delete-expense" data-id="${id}">Delete</button><button class="btn primary" data-do="${pay ? 'edit-payment' : 'edit-expense'}" data-id="${id}">Edit</button></footer>`);
}

// ---------- payments ----------
function startPayment(d = {}) {
  const g = group(d.groupId);
  const other = d.friendId ?? (g ? g.members.find((m) => m !== state.me) : friends()[0]?.id);
  if (!other) return toast('Add a friend first, then record the payment.');
  draft = { payment: true, groupId: null, from: state.me, to: other, currency: g?.currency ?? state.currency, amount: '', date: today(), notes: '', ...d };
  if (!d.from) {
    const open = (g ? debts(state, g.id) : allDebts(state)).find((x) => [x.from, x.to].includes(state.me) && (!d.friendId || [x.from, x.to].includes(d.friendId)));
    if (open) Object.assign(draft, { ...open, amount: toDecimal(open.amount, open.currency) });
  }
  return drawPayment();
}

function drawPayment() {
  const d = draft;
  const ids = [...new Set([...(d.groupId ? group(d.groupId).members : state.people.map((p) => p.id)), ...(d.id ? [d.from, d.to] : [])])];
  if (!ids.includes(d.from)) d.from = ids[0];
  if (!ids.includes(d.to) || d.to === d.from) d.to = ids.find((i) => i !== d.from) ?? '';
  openModal(d.id ? 'Edit payment' : 'Settle up', html`<form data-submit="payment" novalidate><div class="body">
    <p class="help">Records a payment you made another way, such as cash or a bank transfer. No money moves here.</p>
    <div class="two"><label>Who paid<select id="y-from" data-pay="from">${options(ids.map((i) => [i, name(i)]), d.from)}</select></label>
      <label>Who received it<select id="y-to" data-pay="to">${options(ids.map((i) => [i, name(i)]), d.to)}</select></label></div>
    <div class="money"><label>Amount<input id="y-amount" data-pay="amount" class="big" inputmode="decimal" value="${d.amount}" placeholder="0.00"></label><label>Currency<select id="y-currency" data-pay="currency">${currencyOptions(d.currency)}</select></label></div>
    <div class="two"><label>Group<select id="y-group" data-pay="groupId">${options([['', 'No group'], ...state.groups.map((g) => [g.id, g.name])], d.groupId ?? '')}</select></label>
      <label>Date<input type="date" id="y-date" data-pay="date" value="${d.date}"></label></div>
    <label>Note<input id="y-notes" data-pay="notes" value="${d.notes}" maxlength="200"></label></div>
    <footer>${errorLine}<button type="button" class="btn" data-do="close">Cancel</button><button class="btn primary">Save payment</button></footer></form>`);
}

const paymentRecord = ({ id, from, to, amount, currency, groupId, date, notes }) => ({
  id: id ?? uid(), kind: 'payment', groupId: groupId || null, description: 'Payment', category: 'other', amount, currency, date, notes, repeat: null,
  paid: { [from]: amount }, shares: { [to]: amount }, split: { method: 'exact', participants: [to], values: { [to]: toDecimal(amount, currency) } },
  comments: (id && expense(id)?.comments) || [], createdAt: (id && expense(id)?.createdAt) || Date.now(),
});
const paymentText = (from, to, amount, currency) => `${name(from)} paid ${lower(to)} ${format(amount, currency)}`;

function savePayment() {
  const amount = parse(draft.amount, draft.currency);
  if (!(amount > 0)) return say(`Enter an amount above zero, in ${draft.currency}.`);
  if (!draft.to || draft.from === draft.to) return say('Choose two different people.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.date)) return say('Choose a date.');
  const record = paymentRecord({ ...draft, amount, notes: clean(draft.notes) });
  const editing = Boolean(draft.id);
  const { from, to, currency } = draft;
  closeModal();
  return commit(() => {
    const i = state.expenses.findIndex((e) => e.id === record.id);
    if (i < 0) state.expenses.push(record); else state.expenses[i] = record;
    log(editing ? 'Edited payment' : 'Recorded', paymentText(from, to, amount, currency), { expenseId: record.id });
  }, { message: editing ? 'Payment updated' : 'Payment recorded', undoable: true });
}

// ---------- groups and friends ----------
const GROUP_TYPES = { trip: 'Trip', home: 'Home', couple: 'Couple', other: 'Other' };

function editGroup(id) {
  const g = group(id);
  openModal(g ? 'Edit group' : 'New group', html`<form data-submit="group" data-id="${id ?? ''}" novalidate><div class="body">
    <label>Group name<input id="g-name" value="${g?.name ?? ''}" maxlength="60" placeholder="Summer road trip"></label>
    <div class="two"><label>Type<select id="g-type">${options(Object.entries(GROUP_TYPES), g?.type ?? 'trip')}</select></label><label>Currency<select id="g-currency">${currencyOptions(g?.currency ?? state.currency)}</select></label></div>
    <fieldset><legend>Who’s in it</legend>${friends().map((p) => html`<label class="split"><span><input type="checkbox" name="member" value="${p.id}" ${g?.members.includes(p.id) ? html`checked` : ''}>${avatar(p.id)}${p.name}</span></label>`)}
      <label>Add new people<input id="g-new" placeholder="Names, separated by commas" autocomplete="off"></label></fieldset>
    <label class="check"><input type="checkbox" id="g-simplify" ${g ? (g.simplify ? html`checked` : '') : html`checked`}><span><b>Simplify debts</b><small>Settle with fewer payments. Nobody’s total changes.</small></span></label>
    ${g ? html`<div class="actions"><button type="button" class="btn" data-do="convert" data-id="${id}">Convert currencies</button><button type="button" class="btn" data-do="csv" data-id="${id}">Download CSV</button><button type="button" class="btn danger" data-do="delete-group" data-id="${id}">Delete group</button>${online ? html`<button type="button" class="btn danger" data-do="leave" data-id="${id}">Leave group</button>` : ''}</div>` : ''}</div>
    <footer>${errorLine}<button type="button" class="btn" data-do="close">Cancel</button><button class="btn primary">${g ? 'Save group' : 'Create group'}</button></footer></form>`);
}

function saveGroup(form) {
  const id = form.dataset.id;
  const g = group(id);
  const title = clean($('#g-name').value);
  if (!title) return say('Give the group a name.');
  const added = [...new Set($('#g-new').value.split(',').map(clean).filter(Boolean).map((n) => n.slice(0, 40)))];
  const clash = added.find((n) => state.people.some((p) => p.name.toLowerCase() === n.toLowerCase()));
  if (clash) return say(`You already have someone called ${clash}. Tick their name instead.`);
  const members = [state.me, ...[...form.querySelectorAll('[name=member]:checked')].map((i) => i.value)];
  const stuck = g?.members.find((m) => !members.includes(m) && hasOpenBalance(state, id, m));
  if (stuck) return say(`${name(stuck)} still has a balance in this group. Settle it before removing them.`);
  if (members.length + added.length < 2) return say('Add at least one other person.');
  const details = { name: title, type: $('#g-type').value, currency: $('#g-currency').value, simplify: $('#g-simplify').checked };
  const target = g?.id ?? uid();
  closeModal();
  commit(() => {
    const people = added.map((n) => ({ id: uid(), name: n }));
    state.people.push(...people);
    members.push(...people.map((p) => p.id));
    if (g) Object.assign(group(id), details, { members }); else state.groups.push({ id: target, ...details, members });
    log(g ? 'Edited group' : 'Created group', `“${title}”`);
  }, { message: g ? 'Group updated' : 'Group created' });
  if (!g) location.hash = `group-${target}`;
  return undefined;
}

function editFriend(id) {
  if (id && state.groups.some((g) => g.joined?.includes(id))) { toast(`${name(id)} has their own account, so only they can change their name.`); return; }
  openModal(id ? 'Edit friend' : 'Add friend', html`<form data-submit="friend" data-id="${id ?? ''}" novalidate><div class="body"><label>Name<input id="f-name" value="${id ? person(id).name : ''}" maxlength="40" autocomplete="off"></label>
    ${id ? html`<button type="button" class="btn danger" data-do="delete-friend" data-id="${id}">Remove friend</button>` : ''}</div>
    <footer>${errorLine}<button type="button" class="btn" data-do="close">Cancel</button><button class="btn primary">Save</button></footer></form>`);
}

function saveFriend(form) {
  const { id } = form.dataset;
  const value = clean($('#f-name').value);
  if (!value) return say('Enter a name.');
  if (state.people.some((p) => p.id !== id && p.name.toLowerCase() === value.toLowerCase())) return say('Someone already has that name.');
  closeModal();
  return commit(() => { if (id) person(id).name = value; else state.people.push({ id: uid(), name: value }); }, { message: id ? 'Friend updated' : `${value} added` });
}

function convertGroup(id) {
  const g = group(id);
  const others = [...new Set(live(state).filter((e) => e.groupId === id && e.currency !== g.currency).map((e) => e.currency))];
  if (!others.length) return say(`Everything in this group is already in ${g.currency}.`);
  return openModal(`Convert to ${g.currency}`, html`<form data-submit="convert" data-id="${id}" novalidate><div class="body"><p>Rewrites this group’s other currencies in ${g.currency}, so there’s one balance to settle. Enter the rates you want to use.</p>
    ${others.map((c) => html`<label>1 ${c} in ${g.currency}<input id="r-${c}" data-rate="${c}" inputmode="decimal" placeholder="0.00"></label>`)}</div>
    <footer>${errorLine}<button type="button" class="btn" data-do="close">Cancel</button><button class="btn primary">Convert</button></footer></form>`);
}

function saveConvert(form) {
  const { id } = form.dataset;
  const g = group(id);
  const rates = Object.fromEntries([...form.querySelectorAll('[data-rate]')].map((i) => [i.dataset.rate, Number(clean(i.value).replace(',', '.'))]));
  if (Object.values(rates).some((r) => !(r > 0 && r < 1e7))) return say('Enter a rate above zero for each currency.');
  let next;
  try {
    next = state.expenses.map((e) => (e.groupId === id && !e.deleted && rates[e.currency] ? convert(e, g.currency, rates[e.currency]) : e));
  } catch (error) { return say(error.message); }
  closeModal();
  return commit(() => { state.expenses = next; log('Converted', `“${g.name}” to ${g.currency}`); }, { message: `Converted to ${g.currency}`, undoable: true });
}

// ---------- files ----------
function download(filename, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function csv(groupId) {
  // A leading apostrophe stops spreadsheets running text that looks like a formula.
  const cell = (v) => { const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : String(v); return `"${s.replaceAll('"', '""')}"`; };
  const list = live(state).filter((e) => !groupId || e.groupId === groupId).sort(byDate);
  const ids = state.people.map((p) => p.id).filter((id) => list.some((e) => id in e.paid || id in e.shares));
  const rows = [['Date', 'Group', 'Description', 'Category', 'Currency', 'Amount', ...ids.flatMap((id) => [`${person(id).name} paid`, `${person(id).name} share`])].map(cell)];
  for (const e of list) {
    rows.push([...[e.date, group(e.groupId)?.name ?? '', e.description, e.kind === 'payment' ? 'Payment' : CATEGORIES[e.category] ?? 'Other', e.currency].map(cell),
      toDecimal(e.amount, e.currency), ...ids.flatMap((id) => [toDecimal(e.paid[id] ?? 0, e.currency), toDecimal(e.shares[id] ?? 0, e.currency)])]);
  }
  download(`tallyroam-${today()}.csv`, `\ufeff${rows.map((r) => r.join(',')).join('\r\n')}`, 'text/csv');
}

async function importFile(input) {
  const file = input.files[0];
  input.value = '';
  if (!file) return;
  try {
    const data = validate(JSON.parse(await file.text()));
    const replace = () => { const real = !sampling; sampling = false; closeModal(); commit(() => { state = { ...data, ready: true }; addRepeats(); }, { message: 'Backup restored', undoable: real }); location.hash = 'home'; };
    if (online) {
      ask('Add this backup?', `It has ${data.expenses.length} expenses and ${data.groups.length} groups. They’re added to your account as new groups, next to what’s there now.`, 'Add to my account', () => { closeModal(); addToAccount(data, 'Backup added'); });
    } else if (!state.ready) replace();
    else ask('Restore this backup?', `It has ${data.expenses.length} expenses and ${data.groups.length} groups, and replaces everything in this browser now.`, 'Replace my data', replace);
  } catch (error) {
    toast(error instanceof SyntaxError ? 'That file isn’t a Tallyroam backup.' : error.message);
  }
}

// ---------- account ----------
async function addToAccount(data, message) {
  if (!navigator.onLine) { toast('Connect to the internet first.'); return false; }
  toast('Adding to your account.');
  try {
    await cloud.add(data);
    toast(message);
    return true;
  } catch (error) { cloud.fail(error); return false; }
}

/** Redraws for news from the account without disturbing what someone is typing. */
function receive(next) {
  state = next;
  busy = false;
  if (draft?.groupId && !group(draft.groupId)) { closeModal(); toast('That group is no longer available.'); }
  const { id, value, selectionStart } = $('#app').contains(document.activeElement) ? document.activeElement : {};
  render();
  const field = id && document.getElementById(id);
  if (field) {
    if (value !== undefined && field.type !== 'checkbox') field.value = value;
    field.focus();
    if (field.type === 'text' || field.type === 'search') field.setSelectionRange(selectionStart, selectionStart);
  }
  if (state.ready) openInvite();
}

async function openInvite() {
  const { view, id } = route();
  if (view !== 'join' || !online || !state.ready || invite?.code === id) return;
  invite = { code: id };
  try {
    const found = await cloud.openInvite(id ?? '');
    if (found?.member) { location.hash = `group-${found.gid}`; return; }
    invite = { missing: !found, ...found, code: id };
  } catch { invite = { missing: true, code: id }; }
  render();
}

function enter() {
  sampling = false;
  undo = null;
  online = true;
  busy = true;
  render();
  cloud.start({ onState: receive, onError: toast, onOffline() { busy = 'offline'; render(); } });
}

async function signIn() {
  try {
    await cloud.signIn();
    enter();
  } catch (error) {
    const quiet = ['auth/popup-closed-by-user', 'auth/cancelled-popup-request'];
    if (quiet.includes(error.code)) return;
    toast({
      'auth/popup-blocked': 'Your browser blocked the Google window. Allow pop-ups for this site, then try again.',
      'auth/unauthorized-domain': 'This address isn’t on the Firebase project’s list of authorized domains yet.',
      'auth/network-request-failed': 'Google couldn’t be reached. Check your connection.',
    }[error.code] ?? `Sign-in didn’t work (${error.code ?? error.message}).`);
  }
}

async function showInvite(id, reset) {
  try {
    const code = await cloud.invite(id, { reset });
    const g = group(id);
    const link = `${location.origin}${location.pathname}#join-${code}`;
    const waiting = g.members.filter((m) => !(g.joined ?? [state.me]).includes(m)).map(name);
    openModal(`Invite people to ${g.name}`, html`<div class="body"><p>Send this link to the people in the group. After signing in with Google they choose their name and see the same expenses.</p>
      <label>Invite link<input id="invite-link" readonly value="${link}"></label><p class="help">${waiting.length ? `Not joined yet: ${waiting.join(', ')}.` : 'Everyone listed has joined.'} Anyone with the link can join, so reset it if it reaches the wrong person.</p></div>
      <footer><button class="btn" data-do="reset-invite" data-id="${id}">Reset link</button><button class="btn primary" data-do="copy-invite">Copy link</button></footer>`);
  } catch (error) { cloud.fail(error); }
}

// ---------- events ----------
const actions = {
  'sign-in': signIn,
  async 'sign-out'() {
    try { await cloud.signOut(); location.hash = 'home'; location.reload(); } catch (error) { toast(error.message); }
  },
  async move(b) { b.disabled = true; if (await addToAccount(localData(), 'Your earlier expenses are in your account')) store.retire(); render(); },
  invite: (b) => (navigator.onLine ? showInvite(b.dataset.id) : toast('Connect to the internet to make an invite.')),
  'reset-invite': (b) => showInvite(b.dataset.id, true),
  async 'copy-invite'(b) {
    $('#invite-link').select();
    try { await navigator.clipboard.writeText($('#invite-link').value); b.textContent = 'Copied'; } catch { b.textContent = 'Press Ctrl+C to copy'; }
  },
  leave(b) {
    const { id } = b.dataset;
    if (hasOpenBalance(state, id, state.me)) { say('You still have a balance in this group. Settle it before you leave.'); return; }
    ask(`Leave ${group(id).name}?`, 'You’ll stop seeing its expenses. Someone in the group can invite you back.', 'Leave group', () => {
      closeModal();
      location.hash = 'groups';
      cloud.leave(id).catch((error) => cloud.fail(error));
    });
  },
  close: closeModal,
  confirm: () => confirmed?.(),
  undo() { if (undo) { const back = undo; commit(back, { message: 'Undone' }); } },
  tab(b) { groupTab = b.dataset.tab; render(); },
  sample() { sampling = true; undo = null; state = sampleState(); location.hash = 'home'; render(); scrollTo(0, 0); },
  'exit-sample'() { sampling = false; undo = null; state = emptyState(); location.hash = 'home'; render(); scrollTo(0, 0); },
  'add-expense': (b) => startExpense({ groupId: b.dataset.group, friendId: b.dataset.friend }),
  'open-expense': (b) => showExpense(b.dataset.id),
  'edit-expense': (b) => startExpense({ id: b.dataset.id }),
  'edit-payment'(b) {
    const e = expense(b.dataset.id);
    startPayment({ id: e.id, groupId: e.groupId, from: Object.keys(e.paid)[0], to: Object.keys(e.shares)[0], amount: toDecimal(e.amount, e.currency), currency: e.currency, date: e.date, notes: e.notes });
  },
  'delete-expense'(b) {
    const e = expense(b.dataset.id);
    closeModal();
    commit(() => { e.deleted = true; log('Deleted', `“${e.description}”, ${format(e.amount, e.currency)}`, { expenseId: e.id }); }, { message: 'Deleted. You can restore it from Activity.', undoable: true });
  },
  restore(b) {
    const e = expense(b.dataset.id);
    if (e.groupId && !group(e.groupId)) return;
    commit(() => { delete e.deleted; log('Restored', `“${e.description}”`, { expenseId: e.id }); addRepeats(); }, { message: 'Expense restored' });
  },
  method(b) { draft.method = b.dataset.method; draft.values = {}; drawExpense(); },
  settle(b) {
    const { group: groupId, friend: friendId, from, to, amount, currency } = b.dataset;
    startPayment({ groupId: groupId || null, friendId, ...(from && { from, to, currency, amount: toDecimal(Number(amount), currency) }) });
  },
  'settle-all'(b) {
    const { id } = b.dataset;
    const lines = allDebts(state).filter((d) => [d.from, d.to].includes(id) && [d.from, d.to].includes(state.me));
    ask(`Settle everything with ${name(id)}?`, `This records ${lines.map((d) => paymentText(d.from, d.to, d.amount, d.currency)).join(', and ')}. No money moves here.`, 'Record payments', () => {
      closeModal();
      commit(() => {
        for (const d of lines) {
          const record = paymentRecord({ ...d, date: today(), notes: '' });
          state.expenses.push(record);
          log('Recorded', paymentText(d.from, d.to, d.amount, d.currency), { expenseId: record.id });
        }
      }, { message: `Settled up with ${name(id)}`, undoable: true });
    });
  },
  'edit-group': (b) => editGroup(b.dataset.id),
  'edit-friend': (b) => editFriend(b.dataset.id),
  convert: (b) => convertGroup(b.dataset.id),
  csv: (b) => csv(b.dataset.id),
  'delete-group'(b) {
    const g = group(b.dataset.id);
    ask(`Delete ${g.name}?`, 'This removes the group and all of its expenses from everyone’s balance.', 'Delete group', () => {
      closeModal();
      commit(() => { state.groups = state.groups.filter((x) => x.id !== g.id); state.expenses = state.expenses.filter((e) => e.groupId !== g.id); log('Deleted group', `“${g.name}”`); }, { message: 'Group deleted', undoable: true });
      location.hash = 'groups';
    });
  },
  'delete-friend'(b) {
    const { id } = b.dataset;
    if (state.groups.some((g) => g.members.includes(id)) || state.expenses.some((e) => id in e.paid || id in e.shares || e.split.participants.includes(id))) { say(`${name(id)} is part of a group or an expense, so they can’t be removed.`); return; }
    closeModal();
    commit(() => { state.people = state.people.filter((p) => p.id !== id); }, { message: 'Friend removed', undoable: true });
    location.hash = 'friends';
  },
  export() {
    commit(() => { state.lastBackup = Date.now(); });
    download(`tallyroam-backup-${today()}.json`, JSON.stringify(state, null, 1), 'application/json');
  },
  import: () => $('#import-file').click(),
  erase: () => ask('Erase everything?', 'Every friend, group and expense in this browser will go. Download a backup first if you might want them.', 'Erase everything', () => {
    closeModal();
    commit(() => { state = emptyState(); }, { message: 'Everything erased', undoable: true });
  }),
};

const submits = {
  start() {
    commit(() => { person(state.me).name = clean($('#start-name').value) || 'You'; state.currency = $('#start-currency').value; state.ready = true; });
    if (route().view !== 'join') location.hash = 'home';
    openInvite();
  },
  async join(form) {
    const { code, gid } = invite;
    try {
      await cloud.join(code, gid, new FormData(form).get('claim'));
      toast('You’ve joined the group');
      location.hash = `group-${gid}`;
    } catch { toast('Someone may have already joined with that name. Ask for a fresh link and try again.'); }
  },
  profile() {
    const value = clean($('#my-name').value);
    const currency = $('#my-currency').value;
    if (value) commit(() => { person(state.me).name = value; state.currency = currency; }, { message: 'Saved' });
  },
  expense: saveExpense,
  payment: savePayment,
  group: saveGroup,
  friend: saveFriend,
  convert: saveConvert,
  comment(form) {
    const text = clean($('#c-text').value);
    if (!text) return;
    commit(() => expense(form.dataset.id).comments.push({ id: uid(), text, at: Date.now(), ...(online && { by: state.me }) }));
    showExpense(form.dataset.id);
  },
};

document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-do]');
  if (button) actions[button.dataset.do](button);
});

document.addEventListener('submit', (event) => {
  event.preventDefault();
  submits[event.target.dataset.submit]?.(event.target);
});

document.addEventListener('input', ({ target }) => {
  const { field, value, payer, pay } = target.dataset;
  if (target.id === 'filter-text') { filter.text = target.value; $('#list').innerHTML = html`${listFor()}`; }
  if (!draft) return;
  say('');
  if (pay && target.tagName === 'INPUT') draft[pay] = target.value;
  if (field) {
    draft[field] = target.value;
    if (field === 'category') draft.touched = true;
    if (field === 'description' && !draft.touched) { draft.category = guessCategory(target.value); $('#d-category').value = draft.category; }
  }
  if (value) draft.values[value] = target.value;
  if (payer) draft.payers[payer] = target.value;
  if (!draft.payment) updateSplit();
});

document.addEventListener('change', ({ target }) => {
  const { redraw, on, pay } = target.dataset;
  if (target.id === 'filter-category') { filter.category = target.value; $('#list').innerHTML = html`${listFor()}`; }
  if (target.id === 'insight-currency') { insightCurrency = target.value; render(); }
  if (target.id === 'import-file') importFile(target);
  if (target.id === 'simplify') { const { id } = target.dataset; const { checked } = target; commit(() => { group(id).simplify = checked; }); $('#simplify').focus(); }
  if (!draft) return;
  if (pay && target.tagName === 'SELECT') {
    draft[pay] = pay === 'groupId' ? target.value || null : target.value;
    if (pay === 'from' && draft.from === draft.to) draft.to = '';
    if (pay !== 'to') { drawPayment(); document.getElementById(target.id).focus(); }
  }
  if (redraw === 'payer') { draft.payer = target.value; drawExpense(); }
  if (redraw === 'group') {
    const g = group(target.value);
    Object.assign(draft, { groupId: g?.id ?? null, on: g ? [...g.members] : [state.me], values: {}, payers: {}, extra: [] });
    if (g && !draft.id) draft.currency = g.currency;
    if (draft.payer === '*' || !draftPeople().includes(draft.payer)) draft.payer = state.me;
    drawExpense();
  }
  if (on) {
    draft.on = target.checked ? [...draft.on, on] : draft.on.filter((p) => p !== on);
    drawExpense();
  }
});

addEventListener('hashchange', () => {
  filter = { text: '', category: '' };
  groupTab = 'expenses';
  if (modal.open) closeModal();
  render();
  openInvite();
  scrollTo(0, 0);
});

store.subscribe((next) => { if (online || sampling) return; state = next; undo = null; render(); });

// ---------- start ----------
if (!busy && state.ready && addRepeats().length) store.save(state);
render();
if (loaded.problem) toast('Saved data couldn’t be read, so a copy was kept and you’re starting fresh. Restore a backup if you have one.');
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
if (firebaseConfig) {
  try {
    cloud = await openCloud(firebaseConfig, emulators);
    if (cloud.user) enter();
  } catch (error) {
    toast(`Sign-in isn’t available right now (${error.code ?? 'no connection'}). Reload to try again.`);
  }
  if (!online) {
    busy = false;
    if (state.ready && addRepeats().length) store.save(state);
    render();
  }
}
