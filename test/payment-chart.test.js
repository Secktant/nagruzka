import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildTimeline } from '../js/engine.js';
import { chartMonths, monthIndex, monthParts } from '../js/payment-chart.js';

test('chart groups calendar payments, their status and returns independently', () => {
  const state = {
    settings: { startPeriod: '2026-12-15' },
    regulars: [
      { id: 'housing', kind: 'expense', amount: 12000, schedule: 'mid', active: true },
      { id: 'bills', kind: 'expense', amount: 8000, schedule: 'end', active: true },
    ],
    installments: [{ id: 'laptop', total: 19000, plan: [
      { period: '2026-12-15', amount: 6000 },
      { period: '2026-12-15', amount: 9000 },
      { period: '2027-01-15', amount: 4000 },
    ] }],
    records: [
      { period: '2026-12-15', regularId: 'housing', kind: 'expense', amount: 12000, paid: true },
      { period: '2026-12-31', kind: 'expense', amount: 5000 },
      { period: '2026-12-31', kind: 'expense', amount: -3000 },
      { period: '2027-01-15', kind: 'expense', amount: -2000, paid: true },
      { period: '2026-12-31', kind: 'income', amount: 50000 },
      { period: '2026-12-31', kind: 'expense', amount: 9000, skipped: true },
    ],
  };
  const dec = monthIndex(2026, 12);
  const collect = () => chartMonths(buildTimeline(state, '2027-01-31'));
  const months = collect();
  assert.equal(months.has(dec - 1), false);
  assert.deepEqual(months.get(dec), {
    total: 40000, paid: 12000, regular: 20000, installment: 15000, once: 5000,
    expected: 3000, received: 0, periods: 2,
  });
  assert.deepEqual(monthParts(dec + 1), [2027, 1]);
  assert.equal(months.get(dec + 1).total, 24000);
  assert.equal(months.get(dec + 1).received, 2000);
  assert.equal(months.get(dec + 1).expected, 0);

  state.records[1].paid = true;
  assert.equal(collect().get(dec).paid, 17000);
  assert.equal(collect().get(dec).total, 40000);
});

test('chart keeps empty periods, omitted months and return-only months distinct', () => {
  const state = {
    settings: { startPeriod: '2026-11-30' },
    regulars: [], installments: [],
    records: [{ period: '2026-12-15', kind: 'expense', amount: -500 }],
  };
  const months = chartMonths(buildTimeline(state, '2027-01-31'));
  assert.equal(months.has(monthIndex(2026, 10)), false);
  assert.equal(months.get(monthIndex(2026, 11)).periods, 1);
  assert.equal(months.get(monthIndex(2026, 12)).total, 0);
  assert.equal(months.get(monthIndex(2026, 12)).expected, 500);
  assert.equal(months.get(monthIndex(2027, 1)).total, 0);
  assert.equal(months.has(monthIndex(2027, 2)), false);
});
