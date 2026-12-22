import assert from 'node:assert/strict';
import test from 'node:test';
import { calculate, report, reportRange, shiftDay } from '../js/tracker-report.js';
import { balance, linkExpense, newTracker, prepareImport, validateTracker } from '../js/tracker.js';

test('Перелистывание без сдвига локальной даты, понедельник, високосный год и граница года', () => {
  assert.equal(shiftDay('2026-12-22', -1), '2026-12-21');
  assert.deepEqual(reportRange('day', '2026-12-22'), ['2026-12-22', '2026-12-22']);
  assert.deepEqual(reportRange('week', '2026-12-27'), ['2026-12-21', '2026-12-27']);
  assert.deepEqual(reportRange('week', '2026-12-28'), ['2026-12-28', '2027-01-03']);
  assert.deepEqual(reportRange('month', '2024-03-31', undefined, -1), ['2024-02-01','2024-02-29']);
  assert.deepEqual(reportRange('year', '2024-12-31', undefined, 1), ['2025-01-01','2025-12-31']);
  assert.deepEqual(reportRange('custom', '2026-12-21', '2026-12-22', -1), ['2026-12-19','2026-12-20']);
  assert.throws(() => reportRange('custom', '2026-12-22','2026-12-21'));
});

test('Оба конца диапазона включены, доходы отдельно, итог не меняет баланс', () => {
  const t = newTracker('2026-12-01',1000000);
  t.entries = [-200000, -50025, 70000, -1000].map((cents,i) => ({
    cents, date: '2026-12-' + (21 + i), category: i === 2 ? 'Зарплата' : 'Дом',
  }));
  const range = reportRange('custom','2026-12-21','2026-12-23');
  assert.deepEqual(report(t.entries, range, false).groups, [['Дом',250025]]);
  assert.equal(report(t.entries, range, true).total, 70000);
  assert.equal(balance(t),818975);
});

test('Калькулятор в копейках, дробные множители и недопустимые значения', () => {
  assert.equal(calculate('12,3','+', '0.05'),1235);
  assert.equal(calculate('20','−', '1,1'),1890);
  assert.equal(calculate('12,35','×', '1,5'),1853);
  assert.equal(calculate('1','÷', '8'),13);
  assert.throws(() => calculate('2','÷','0'));
  assert.throws(() => calculate('1','+','3+4'));
});

test('Оформление и теги дополняют прежний импорт один раз, пользовательский выбор сохранён', () => {
  const row = { id:'mm:a', date:'2026-12-21', cents:-200000, category:'Дом' };
  const style = { kind:'expenses', name:'Дом', color:'#56bbaa', symbol:'home' };
  const data = { expenses:['Дом'], incomes:[], entries:[{...row,tags:['Ремонт']}], balance:800000, styles:[style] };
  const t = newTracker('2026-12-01',1000000);
  t.entries.push(row);
  const first = prepareImport(t,data,'2026-12-22');
  assert.equal(first.added,0);
  assert.equal(first.enriched,2);
  assert.equal(balance(first.tracker),800000);
  assert.deepEqual(first.tracker.entries[0].tags,['Ремонт']);
  first.tracker.entries[0].tags = [];
  first.tracker.styles[0] = {...style,color:'#123456'};
  const second = prepareImport(first.tracker,data,'2026-12-22');
  assert.equal(second.enriched,0);
  assert.deepEqual(second.tracker,first.tracker);
  const renamed = structuredClone(first.tracker);
  renamed.expenses[renamed.expenses.indexOf('Дом')] = 'Жильё';
  renamed.entries[0].category = 'Жильё';
  validateTracker({settings:{tracker:renamed}, records:[]});
  assert.equal(prepareImport(renamed,data,'2026-12-22').tracker.styles.length,0);
  for (const bad of [{symbol:'<svg>'},{color:'red;display:none'},{kind:'constructor'}]) {
    const tracker = {...t,styles:[{...style,...bad}]};
    assert.throws(() => validateTracker({settings:{tracker},records:[]}));
  }
});

test('Переопределение при оплате не меняет категорию рассрочки и регулярного платежа', () => {
  for (const kind of ['installmentId','regularId']) {
    const source = {id:'src',trackerCategory:'Дом'};
    const p = {id:'payment', [kind]:'src', amount:2000, paid:true, kind:'expense'};
    const state = {settings:{tracker:newTracker('2026-12-01')}, installments:[source], regulars:[source], records:[p]};
    linkExpense(state,p,'2026-12-22','Связь');
    assert.equal(source.trackerCategory,'Дом');
    assert.equal(state.settings.tracker.entries[0].category,'Связь');
  }
});
