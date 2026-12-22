import test from 'node:test';
import assert from 'node:assert/strict';
import { balance, linkExpense, matches, newTracker, parseCents, prepareImport, unlinkExpense, validateTracker } from '../js/tracker.js';
import { exportState } from '../js/db.js';

const date = '2026-12-05';
const row = { id: 'mm:1', date, category: 'Связь', cents: -70000 };
const payment = { id: 'p', amount: 700, kind: 'expense', paid: true, regularId: 'r' };

function fixture() {
  const tracker = newTracker('2026-12-01', 1000000);
  tracker.entries.push({ ...row });
  return { settings: { tracker }, regulars: [{ id: 'r' }], records: [{ ...payment }] };
}

test('Копейки и границы дат без часового сдвига', () => {
  assert.equal(parseCents('1 000,05'), 100005);
  assert.equal(parseCents('−0.01'), -1);
  for (const v of ['', 'NaN', '1e3', '1,001']) assert.throws(() => parseCents(v));
  const s = fixture();
  for (const day of ['2026-12-02', date, '2026-12-08']) assert.equal(matches(s, 70000, 'Связь', day).length, 1);
  for (const day of ['2026-12-01', '2026-12-09']) assert.equal(matches(s, 70000, 'Связь', day).length, 0);
  assert.equal(matches(s, 70001, 'Связь', date).length, 0);
  assert.equal(matches(s, 70000, 'Кафе', date).length, 0);
});

test('Привязка, повтор и отмена сохраняют независимую трату и категорию', () => {
  const s = fixture(), t = s.settings.tracker, r = s.records[0];
  linkExpense(s, r, date, row.category, row.id);
  assert.equal(balance(t), 930000);
  assert.equal(s.regulars[0].trackerCategory, row.category);
  assert.equal(matches(s, 70000, row.category, date).length, 0);
  assert.throws(() => linkExpense(s, { ...payment, id: 'p2' }, date, row.category, row.id));
  assert.deepEqual(JSON.parse(exportState(s)).settings.tracker, t);
  unlinkExpense(s, r);
  assert.deepEqual(t.entries, [row]);
  linkExpense(s, r, date, row.category);
  assert.equal(balance(t), 860000);
  unlinkExpense(s, r);
  assert.deepEqual(t.entries, [row]);
});

test('Копия с одинаковыми операциями, отдельным начальным остатком и повтором', () => {
  const data = { entries: [row, { ...row, id: 'mm:2' }], expenses: ['Связь'], incomes: [], balance: 12345 };
  const { tracker } = prepareImport(null, data, date);
  assert.equal(tracker.opening, 152345);
  assert.equal(balance(tracker), 12345);
  assert.equal(prepareImport(tracker, data, date).added, 0);
  const existing = newTracker('2026-12-06', 50000);
  existing.entries.push({ ...row, date: existing.start, id: 'manual' });
  const history = prepareImport(existing, data, '2026-12-06');
  assert.equal(history.added, 2);
  assert.equal(balance(history.tracker), -20000);
  assert.equal(existing.entries.length, 1);
});

test('Снимки с ошибочными полями и повторными связями отклоняются до записи', () => {
  for (const fields of [{ date: '2026-02-29' }, { cents: 0.1 }, { category: 'чужая' }, { id: null }]) {
    const s = fixture();
    Object.assign(s.settings.tracker.entries[0], fields);
    assert.throws(() => validateTracker(s));
  }
  const s = fixture();
  s.records[0].trackerId = row.id;
  s.records.push({ ...s.records[0], id: 'p2' });
  assert.throws(() => validateTracker(s));
  validateTracker({ settings: {}, records: [] });
});

test('Справочники при первом импорте и после переименования резервной категории', () => {
  const t = newTracker('2026-12-06');
  t.expenses.push('Спорт');
  t.expenses[t.expenses.indexOf('Без категории')] = 'Разное';
  const data = { entries: [{ ...row, category: 'Без категории' }], expenses: [], incomes: [], balance: 5000 };
  const result = prepareImport(t, data, '2026-12-06');
  assert.ok(result.tracker.expenses.includes('Спорт'));
  assert.ok(result.tracker.expenses.includes('Без категории'));
  assert.throws(() => validateTracker({ settings: {}, records: [{ ...payment, trackerId: row.id }] }));
});
