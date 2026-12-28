import { computeShares, emptyState, ymd } from './model.js';
import { toDecimal } from './money.js';

const ago = (days) => { const d = new Date(); d.setDate(d.getDate() - days); return ymd(d); };

export function sampleState(name = 'Akhtar') {
  const s = emptyState();
  s.ready = true;
  s.currency = 'AUD';
  s.people = [['me', name], ['anee', 'Anee'], ['ali', 'Ali'], ['yomi', 'Yomi']].map(([id, n]) => ({ id, name: n }));
  s.groups = [
    { id: 'melbourne', name: 'Melbourne long weekend', type: 'trip', currency: 'AUD', members: ['me', 'anee', 'ali', 'yomi'], simplify: true },
    { id: 'flat', name: 'Flat 4B', type: 'home', currency: 'AUD', members: ['me', 'yomi'], simplify: false },
  ];
  let n = 0;
  const add = (days, groupId, description, category, amount, payer, ids, extra = {}) => {
    const { method = 'equal', values = {}, currency = 'AUD', kind = 'expense', repeat = null } = extra;
    const split = { method, participants: ids, values };
    n += 1;
    s.expenses.push({
      id: `sample${n}`, kind, groupId, description, category, amount, currency, date: ago(days), split, repeat,
      paid: { [payer]: amount }, shares: computeShares(amount, currency, split).shares, notes: '', comments: [], createdAt: Date.now() - days * 864e5,
    });
  };
  const all = ['me', 'anee', 'ali', 'yomi'];
  add(24, 'melbourne', 'Apartment in Fitzroy', 'stay', 48600, 'me', all);
  add(23, 'melbourne', 'Airport taxi', 'transport', 2350, 'ali', all);
  add(23, 'melbourne', 'Seafood dinner', 'food', 13480, 'anee', all, { method: 'shares', values: { me: '1', anee: '2', ali: '1', yomi: '1' } });
  add(22, 'melbourne', 'Tram day passes', 'transport', 2720, 'yomi', all);
  add(22, 'melbourne', 'Surf lesson', 'fun', 9000, 'ali', ['me', 'ali']);
  add(21, 'melbourne', 'Airport lunch', 'food', 3100, 'me', all);
  add(12, 'melbourne', 'Payment', 'other', 5000, 'yomi', ['me'], { kind: 'payment', method: 'exact', values: { me: toDecimal(5000, 'AUD') } });
  add(40, 'flat', 'Electricity', 'utilities', 7415, 'yomi', ['me', 'yomi']);
  add(9, 'flat', 'Weekly groceries', 'groceries', 6240, 'me', ['me', 'yomi']);
  add(5, 'flat', 'Internet', 'utilities', 3500, 'yomi', ['me', 'yomi'], { repeat: { every: 'monthly', anchor: Number(ago(5).slice(8)) } });
  add(3, null, 'Concert tickets', 'fun', 8800, 'anee', ['me', 'anee']);
  return s;
}

export const hasSample = (state) => state.expenses.some((e) => /^sample\d+$/.test(e.id));

/** True when saved data is the sample and nothing the person added. Its Internet bill repeats by itself. */
export function onlySample(state) {
  const groups = ['lisbon', 'melbourne', 'flat'];
  const people = ['me', 'maya', 'tom', 'lena', 'anee', 'ali', 'yomi'];
  return hasSample(state) && state.groups.every((g) => groups.includes(g.id)) && state.people.every((p) => people.includes(p.id))
    && state.expenses.every((e) => /^sample\d+$/.test(e.id) || (e.groupId === 'flat' && e.description === 'Internet'));
}
