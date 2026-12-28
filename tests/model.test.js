import test from 'node:test';
import assert from 'node:assert/strict';
import { allocate, parse, toDecimal } from '../js/money.js';
import {
  computeShares, convert, debts, emptyState, friendBalances, nets, nextDate, runRecurring, settle, validate,
} from '../js/model.js';
import { sampleState } from '../js/sample.js';

const total = (map) => Object.values(map).reduce((a, b) => a + b, 0);
const expense = (id, amount, paid, ids, more = {}) => {
  const split = { method: 'equal', participants: ids, values: {} };
  return {
    id, kind: 'expense', groupId: 'g', description: id, category: 'other', amount, currency: 'EUR', date: '2026-01-31',
    paid, split, shares: computeShares(amount, 'EUR', split).shares, comments: [], repeat: null, ...more,
  };
};
const world = (expenses, simplify = false) => ({
  ...emptyState(),
  people: ['me', 'a', 'b', 'c'].map((id) => ({ id, name: id })),
  groups: [{ id: 'g', name: 'G', currency: 'EUR', members: ['me', 'a', 'b', 'c'], simplify }],
  expenses,
});

test('parses the ways people type amounts', () => {
  const cases = [['12.50', 1250], ['1,234.50', 123450], ['1.234,50', 123450], ['12,5', 1250], ['1,234', 123400], ['1,00,000', 10000000],
    ['.5', 50], ['0.1', 10], ['-3', -300], ['12.345', null], ['1.2.3', null], ['abc', null], ['', null], ['1e5', null], ['1,2,3', null]];
  for (const [text, want] of cases) assert.equal(parse(text, 'EUR'), want, text);
  assert.equal(parse('1500', 'JPY'), 1500);
  assert.equal(parse('15.5', 'JPY'), null);
  assert.equal(parse('1.234', 'KWD'), 1234);
  assert.equal(toDecimal(1234, 'KWD'), '1.234');
});

test('allocation never loses a cent', () => {
  assert.deepEqual(allocate(10000, [1, 1, 1]), [3334, 3333, 3333]);
  for (let i = 1; i < 2000; i += 7) {
    const parts = allocate(i, [1, 2.5, 33.33, 0]);
    assert.equal(parts.reduce((a, b) => a + b), i);
    assert.equal(parts[3], 0);
  }
});

test('split methods', () => {
  const go = (method, values, amount = 10000) => computeShares(amount, 'EUR', { method, participants: ['me', 'a'], values });
  assert.deepEqual(go('exact', { me: '30', a: '70' }).shares, { me: 3000, a: 7000 });
  assert.equal(go('exact', { me: '30', a: '60' }).left, 1000);
  assert.deepEqual(go('percent', { me: '25', a: '75' }).shares, { me: 2500, a: 7500 });
  assert.equal(go('percent', { me: '25', a: '70' }).error, 'percent');
  assert.deepEqual(go('shares', { me: '1', a: '3' }).shares, { me: 2500, a: 7500 });
  assert.deepEqual(go('adjust', { a: '20' }).shares, { me: 4000, a: 6000 });
  assert.deepEqual(go('adjust', { a: '-20' }).shares, { me: 6000, a: 4000 });
  assert.ok(go('adjust', { a: '200' }).error);
  assert.ok(go('shares', {}).error);
  assert.ok(computeShares(100, 'EUR', { method: 'equal', participants: [] }).error);
});

test('simplifying keeps every net and cuts a chain of debts', () => {
  const list = [expense('x', 1000, { me: 1000 }, ['a']), expense('y', 1000, { a: 1000 }, ['b'])];
  assert.equal(debts(world(list), 'g').length, 2);
  assert.deepEqual(debts(world(list, true), 'g'), [{ from: 'b', to: 'me', amount: 1000, currency: 'EUR', groupId: 'g' }]);
});

test('settle clears random nets exactly', () => {
  for (let round = 0; round < 200; round += 1) {
    const v = [1, 2, 3, 4].map(() => Math.floor(Math.random() * 20001) - 10000);
    const net = { me: v[0], a: v[1], b: v[2], c: v[3], d: -(v[0] + v[1] + v[2] + v[3]) };
    const after = { ...net };
    const list = settle(net);
    for (const t of list) { after[t.from] += t.amount; after[t.to] -= t.amount; }
    assert.ok(Object.values(after).every((x) => x === 0));
    assert.ok(list.length <= 4);
  }
});

test('multiple payers, payments and currencies', () => {
  const dinner = expense('d', 9000, { me: 6000, a: 3000 }, ['me', 'a', 'b']);
  const state = world([dinner]);
  assert.deepEqual(friendBalances(state), { b: { EUR: 3000 } });
  const pay = { ...expense('p', 3000, { b: 3000 }, ['me']), kind: 'payment' };
  const yen = { ...expense('j', 900, { a: 900 }, ['me', 'a', 'b']), currency: 'JPY' };
  assert.deepEqual(friendBalances(world([dinner, pay, yen])), { a: { JPY: -300 } });
  assert.deepEqual(friendBalances(world([{ ...dinner, deleted: true }])), {});
});

test('repeats keep the month-end day and hand the schedule on', () => {
  assert.equal(nextDate('2026-01-31', 'monthly', 31), '2026-02-28');
  assert.equal(nextDate('2026-02-28', 'monthly', 31), '2026-03-31');
  assert.equal(nextDate('2028-02-29', 'yearly', 29), '2029-02-28');
  assert.equal(nextDate('2026-12-28', 'weekly'), '2027-01-04');
  const state = world([expense('rent', 100, { me: 100 }, ['me', 'a'], { repeat: { every: 'monthly', anchor: 31 } })]);
  assert.deepEqual(runRecurring(state, '2026-04-15').map((e) => e.date), ['2026-02-28', '2026-03-31']);
  assert.equal(state.expenses.filter((e) => e.repeat).length, 1);
  assert.equal(runRecurring(state, '2026-04-15').length, 0);
});

test('converting keeps payers and shares equal to the total', () => {
  const e = expense('x', 10001, { me: 5000, a: 5001 }, ['me', 'a', 'b']);
  const out = convert(e, 'JPY', 161.37);
  assert.equal(out.amount, 16139);
  assert.equal(total(out.paid), out.amount);
  assert.equal(total(out.shares), out.amount);
  assert.throws(() => convert(expense('tiny', 1, { me: 1 }, ['a']), 'EUR', 0.01));
});

test('backups round-trip and damaged ones are refused', () => {
  const state = sampleState();
  assert.deepEqual(validate(JSON.parse(JSON.stringify(state))), state);
  for (const c of Object.values(nets(state.expenses))) assert.equal(total(c), 0);
  const bad = structuredClone(state);
  bad.expenses[0].shares.me += 1;
  assert.throws(() => validate(bad), /Apartment/);
  assert.throws(() => validate({}), /version/);
  const evil = structuredClone(state);
  evil.people[1].id = '"><img>';
  assert.throws(() => validate(evil), /person/);
});
