import { allocate, decimals, parse, toDecimal, CURRENCIES } from './money.js';

export const VERSION = 1;
export const METHODS = ['equal', 'exact', 'percent', 'shares', 'adjust'];
export const REPEATS = ['weekly', 'fortnightly', 'monthly', 'yearly'];

export const uid = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return Array.from(bytes, (b) => (b % 36).toString(36)).join('');
};

export const emptyState = () => ({
  version: VERSION, me: 'me', currency: 'USD', ready: false, lastBackup: null,
  people: [{ id: 'me', name: 'You' }], groups: [], expenses: [], activity: [],
});

const sum = (values) => values.reduce((a, b) => a + b, 0);

/** Turns what the person typed into exact shares. Returns { shares } or { error }. */
export function computeShares(amount, currency, split) {
  const { method, participants: ids, values = {} } = split;
  if (!ids.length) return { error: 'Choose at least one person to split with.' };
  const zip = (list) => ({ shares: Object.fromEntries(ids.map((id, i) => [id, list[i]])) });

  if (method === 'equal') return zip(allocate(amount, ids.map(() => 1)));

  if (method === 'exact' || method === 'adjust') {
    const typed = ids.map((id) => (String(values[id] ?? '').trim() ? parse(values[id], currency) : 0));
    if (typed.some((v) => v === null)) return { error: 'One of the amounts isn’t a valid number.' };
    const left = amount - sum(typed);
    if (method === 'exact') {
      if (typed.some((v) => v < 0)) return { error: 'Amounts can’t be negative.' };
      return left === 0 ? zip(typed) : { error: 'mismatch', left };
    }
    if (left < 0) return { error: 'The adjustments add up to more than the total.' };
    const base = allocate(left, ids.map(() => 1));
    const shares = typed.map((v, i) => v + base[i]);
    return shares.some((v) => v < 0) ? { error: 'An adjustment takes someone below zero.' } : zip(shares);
  }

  const weights = ids.map((id) => {
    const text = String(values[id] ?? '').trim().replace(',', '.');
    return text ? Number(text) : 0;
  });
  if (weights.some((v) => !Number.isFinite(v) || v < 0 || v > 1e6)) return { error: 'Use positive numbers only.' };
  if (method === 'percent') {
    const left = 100 - sum(weights);
    if (Math.abs(left) > 0.011) return { error: 'percent', left };
  }
  if (sum(weights.map((v) => Math.round(v * 1e6))) <= 0) return { error: 'Give at least one person a share.' };
  return zip(allocate(amount, weights));
}

/** Who gained and who owes on a set of expenses: { currency: { personId: net } }. */
export function nets(expenses) {
  const out = {};
  for (const e of expenses) {
    const c = (out[e.currency] ??= {});
    for (const [id, v] of Object.entries(e.paid)) c[id] = (c[id] ?? 0) + v;
    for (const [id, v] of Object.entries(e.shares)) c[id] = (c[id] ?? 0) - v;
  }
  return out;
}

/** Settles a set of nets with few transfers by matching the largest debts first. */
export function settle(net) {
  const side = (sign) => Object.entries(net)
    .filter(([, v]) => v * sign > 0)
    .map(([id, v]) => ({ id, v: v * sign }))
    .sort((a, b) => b.v - a.v || (a.id < b.id ? -1 : 1));
  const owed = side(1);
  const owing = side(-1);
  const out = [];
  let i = 0;
  let j = 0;
  while (i < owing.length && j < owed.length) {
    const amount = Math.min(owing[i].v, owed[j].v);
    out.push({ from: owing[i].id, to: owed[j].id, amount });
    if (!(owing[i].v -= amount)) i += 1;
    if (!(owed[j].v -= amount)) j += 1;
  }
  return out;
}

/** Debts as they arose, expense by expense, with opposite debts between a pair cancelled. */
function pairwise(expenses) {
  const pairs = new Map();
  for (const e of expenses) {
    for (const t of settle(nets([e])[e.currency])) {
      const [a, b] = [t.from, t.to].sort();
      const key = `${a}|${b}`;
      pairs.set(key, (pairs.get(key) ?? 0) + (t.from === a ? t.amount : -t.amount));
    }
  }
  return [...pairs].filter(([, v]) => v).map(([key, v]) => {
    const [a, b] = key.split('|');
    return v > 0 ? { from: a, to: b, amount: v } : { from: b, to: a, amount: -v };
  });
}

export const live = (state) => state.expenses.filter((e) => !e.deleted);

/** Outstanding transfers in one group, or outside groups when groupId is null. */
export function debts(state, groupId) {
  const list = live(state).filter((e) => e.groupId === groupId);
  const simplify = groupId && state.groups.find((g) => g.id === groupId)?.simplify;
  return [...new Set(list.map((e) => e.currency))].flatMap((currency) => {
    const inCurrency = list.filter((e) => e.currency === currency);
    const transfers = simplify ? settle(nets(inCurrency)[currency] ?? {}) : pairwise(inCurrency);
    return transfers.map((t) => ({ ...t, currency, groupId }));
  });
}

export const allDebts = (state) => [null, ...state.groups.map((g) => g.id)].flatMap((id) => debts(state, id));

/** Balance per friend: { friendId: { currency: amount } }, positive when they owe you. */
export function friendBalances(state, list = allDebts(state)) {
  const out = {};
  for (const d of list) {
    if (d.from !== state.me && d.to !== state.me) continue;
    const other = d.from === state.me ? d.to : d.from;
    const c = (out[other] ??= {});
    c[d.currency] = (c[d.currency] ?? 0) + (d.to === state.me ? d.amount : -d.amount);
  }
  for (const c of Object.values(out)) for (const k of Object.keys(c)) if (!c[k]) delete c[k];
  return out;
}

export function hasOpenBalance(state, groupId, personId) {
  const all = nets(live(state).filter((e) => e.groupId === groupId));
  return Object.values(all).some((c) => c[personId]);
}

const pad = (n) => String(n).padStart(2, '0');
export const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** anchor is the original day of the month, so 31 Jan goes to 28 Feb and then 31 Mar. */
export function nextDate(date, every, anchor) {
  const [y, m, d] = date.split('-').map(Number);
  if (every === 'weekly' || every === 'fortnightly') return ymd(new Date(y, m - 1, d + (every === 'weekly' ? 7 : 14)));
  const first = every === 'monthly' ? new Date(y, m, 1) : new Date(y + 1, m - 1, 1);
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  return ymd(new Date(first.getFullYear(), first.getMonth(), Math.min(anchor || d, last)));
}

/** Copies of a repeating expense that have fallen due. The newest one carries the schedule on. */
export function repeatsDue(source, today) {
  const copies = [];
  let e = source;
  while (e.repeat && copies.length < 1000) {
    const date = nextDate(e.date, e.repeat.every, e.repeat.anchor);
    if (date > today) break;
    if (copies.length) e.repeat = null;
    e = { ...structuredClone(e), repeat: source.repeat, id: uid(), date, comments: [], createdAt: Date.now() };
    copies.push(e);
  }
  return copies;
}

export function runRecurring(state, today) {
  const added = [];
  for (const e of live(state).filter((x) => x.repeat)) {
    const copies = repeatsDue(e, today);
    if (copies.length) e.repeat = null;
    state.expenses.push(...copies);
    added.push(...copies);
  }
  return added;
}

/** What changed between two states: { settings, people, groups, expenses }. */
export function diff(before, after) {
  const list = (key) => {
    const old = new Map(before[key].map((x) => [x.id, x]));
    const now = new Map(after[key].map((x) => [x.id, x]));
    return [...new Set([...old.keys(), ...now.keys()])]
      .map((id) => ({ id, before: old.get(id) ?? null, after: now.get(id) ?? null }))
      .filter((c) => JSON.stringify(c.before) !== JSON.stringify(c.after));
  };
  const settings = {};
  for (const key of ['currency', 'lastBackup', 'ready']) if (before[key] !== after[key]) settings[key] = before[key];
  return { settings, people: list('people'), groups: list('groups'), expenses: structuredClone(list('expenses')) };
}

/** Takes back one set of changes and leaves anything else that has happened since alone. */
export function revert(state, changes) {
  Object.assign(state, changes.settings);
  for (const key of ['people', 'groups', 'expenses']) {
    for (const { id, before } of changes[key]) {
      const i = state[key].findIndex((x) => x.id === id);
      if (i >= 0) state[key].splice(i, 1, ...(before ? [before] : []));
      else if (before) state[key].push(before);
    }
  }
}

/** Rewrites one expense in another currency; rate is "1 old = rate new". */
export function convert(e, to, rate) {
  const amount = Math.round((e.amount / 10 ** decimals(e.currency)) * rate * 10 ** decimals(to));
  if (!(amount > 0) || !Number.isSafeInteger(amount)) throw new Error(`“${e.description}” is too small or large to convert at that rate.`);
  const spread = (map) => {
    const ids = Object.keys(map);
    const parts = allocate(amount, ids.map((id) => map[id]));
    return Object.fromEntries(ids.map((id, i) => [id, parts[i]]));
  };
  const out = { ...e, amount, currency: to, paid: spread(e.paid), original: e.original ?? { amount: e.amount, currency: e.currency } };
  if (['equal', 'percent', 'shares'].includes(e.split.method)) {
    out.shares = computeShares(amount, to, e.split).shares;
  } else {
    out.shares = spread(e.shares);
    out.split = {
      method: 'exact', participants: Object.keys(out.shares),
      values: Object.fromEntries(Object.entries(out.shares).map(([id, v]) => [id, toDecimal(v, to)])),
    };
  }
  return out;
}

const okId = (id) => typeof id === 'string' && /^[a-z0-9]{1,40}$/.test(id);

/** True when an expense is complete and its payers and shares both add up. */
export function checkExpense(e, known) {
  const sums = (map) => map && typeof map === 'object' && Object.entries(map).every(([id, v]) => known(id) && Number.isSafeInteger(v) && v >= 0)
    && sum(Object.values(map)) === e.amount;
  return Boolean(okId(e?.id) && ['expense', 'payment'].includes(e.kind) && typeof e.description === 'string'
    && Number.isSafeInteger(e.amount) && e.amount > 0 && CURRENCIES.includes(e.currency) && /^\d{4}-\d{2}-\d{2}$/.test(e.date)
    && sums(e.paid) && sums(e.shares) && METHODS.includes(e.split?.method)
    && Array.isArray(e.split.participants) && e.split.participants.every(known)
    && Array.isArray(e.comments) && (!e.repeat || REPEATS.includes(e.repeat.every)));
}

/** Checks a backup before it replaces anything. Throws with a readable reason. */
export function validate(data) {
  const fail = (why) => { throw new Error(`This isn’t a usable Tallyroam backup: ${why}.`); };
  if (!data || typeof data !== 'object') fail('it has no data');
  if (data.version !== VERSION) fail('its version isn’t supported');
  for (const key of ['people', 'groups', 'expenses', 'activity']) if (!Array.isArray(data[key])) fail(`“${key}” is missing`);
  const people = new Set(data.people.map((p) => (okId(p?.id) && typeof p.name === 'string' ? p.id : fail('a person is damaged'))));
  if (!people.has(data.me)) fail('it doesn’t say who you are');
  if (!CURRENCIES.includes(data.currency)) fail('the currency is unknown');
  const groups = new Set(data.groups.map((g) => (
    okId(g?.id) && typeof g.name === 'string' && CURRENCIES.includes(g.currency) && Array.isArray(g.members) && g.members.every((m) => people.has(m))
      ? g.id : fail('a group is damaged'))));
  for (const e of data.expenses) {
    const ok = checkExpense(e, (id) => people.has(id)) && (e.groupId === null || groups.has(e.groupId));
    if (!ok) fail(`the expense “${String(e?.description ?? 'unknown').slice(0, 40)}” is damaged`);
  }
  return data;
}
