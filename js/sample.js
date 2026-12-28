import { computeShares, emptyState, ymd } from './model.js';
import { toDecimal } from './money.js';

const ago = (days) => { const d = new Date(); d.setDate(d.getDate() - days); return ymd(d); };

export function sampleState(name = 'You') {
  const s = emptyState();
  s.ready = true;
  s.currency = 'EUR';
  s.people = [['me', name], ['maya', 'Maya'], ['tom', 'Tom'], ['lena', 'Lena']].map(([id, n]) => ({ id, name: n }));
  s.groups = [
    { id: 'lisbon', name: 'Lisbon long weekend', type: 'trip', currency: 'EUR', members: ['me', 'maya', 'tom', 'lena'], simplify: true },
    { id: 'flat', name: 'Flat 4B', type: 'home', currency: 'EUR', members: ['me', 'lena'], simplify: false },
  ];
  let n = 0;
  const add = (days, groupId, description, category, amount, payer, ids, extra = {}) => {
    const { method = 'equal', values = {}, currency = 'EUR', kind = 'expense', repeat = null } = extra;
    const split = { method, participants: ids, values };
    n += 1;
    s.expenses.push({
      id: `sample${n}`, kind, groupId, description, category, amount, currency, date: ago(days), split, repeat,
      paid: { [payer]: amount }, shares: computeShares(amount, currency, split).shares, notes: '', comments: [], createdAt: Date.now() - days * 864e5,
    });
  };
  const all = ['me', 'maya', 'tom', 'lena'];
  add(24, 'lisbon', 'Apartment in Alfama', 'stay', 48600, 'me', all);
  add(23, 'lisbon', 'Airport taxi', 'transport', 2350, 'tom', all);
  add(23, 'lisbon', 'Seafood dinner', 'food', 13480, 'maya', all, { method: 'shares', values: { me: '1', maya: '2', tom: '1', lena: '1' } });
  add(22, 'lisbon', 'Tram day passes', 'transport', 2720, 'lena', all);
  add(22, 'lisbon', 'Surf lesson', 'fun', 9000, 'tom', ['me', 'tom']);
  add(21, 'lisbon', 'Airport lunch', 'food', 3100, 'me', all, { currency: 'GBP' });
  add(12, 'lisbon', 'Payment', 'other', 5000, 'lena', ['me'], { kind: 'payment', method: 'exact', values: { me: toDecimal(5000, 'EUR') } });
  add(40, 'flat', 'Electricity', 'utilities', 7415, 'lena', ['me', 'lena']);
  add(9, 'flat', 'Weekly groceries', 'groceries', 6240, 'me', ['me', 'lena']);
  add(5, 'flat', 'Internet', 'utilities', 3500, 'lena', ['me', 'lena'], { repeat: { every: 'monthly', anchor: Number(ago(5).slice(8)) } });
  add(3, null, 'Concert tickets', 'fun', 8800, 'maya', ['me', 'maya']);
  return s;
}
