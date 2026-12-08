// Headless boot-smoke: грузит приложение в реальном Chromium и проверяет, что оно
// СТАРТУЕТ и все вкладки рендерятся без ошибок консоли. Ловит класс, который
// node --test и node --check НЕ видят: несовпадение export/import между модулями
// (ESM-линковка) — «белый экран». Сам сервит статику мини-сервером, чтобы не тянуть
// внешних зависимостей. Запуск: node tools/smoke.mjs (из корня). Ненулевой код = провал.

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { chromium } from 'playwright';
import { launchOptions, traceStart, traceFinish } from './browser-trace.mjs';

const ROOT = process.cwd();
const PORT = 8137;
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.wasm': 'application/wasm',
};

const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(req.url.split('?')[0]);
    if (p === '/') p = '/index.html';
    const file = join(ROOT, normalize(p));
    if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
    const buf = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(buf);
  } catch { res.writeHead(404); res.end('not found'); }
});
await new Promise((r) => server.listen(PORT, r));

const fail = (msg) => { console.error('✖ SMOKE FAIL: ' + msg); };
const errors = [];
let exitCode = 0;

const browser = await chromium.launch(launchOptions());
const context = await browser.newContext();
try {
  await traceStart(context);
  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console.error: ' + m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

  await page.clock.setFixedTime(new Date('2026-12-08T12:00:00Z'));
  await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'load' });

  // 1) приложение загрузилось: вкладка «Периоды» отрисовала карточки периодов
  //    (если модуль не слинковался — здесь таймаут, что и есть детектор «белого
  //    экрана»). Считаем именно карточки, а не длину текста: с 1.3.0 во вьюхе
  //    есть ещё рельс года, и его названий месяцев хватило бы на любой порог длины.
  await page.waitForFunction(
    () => document.querySelectorAll('#periods .card').length >= 1,
    { timeout: 15000 },
  ).catch(() => { throw new Error('«Периоды» не отрисовались за 15с — приложение не стартовало'); });

  // 1b) рельс года: ровно 12 строк-месяцев независимо от данных. Рисуется из
  //     renderPeriods(), поэтому пустой рельс = вьюха отработала наполовину.
  const railRows = await page.$$eval('#year-rail .rail-row', (els) => els.length).catch(() => 0);
  if (railRows !== 12) throw new Error(`рельс года: ${railRows} месяцев вместо 12`);

  // 2) каждая вкладка рендерится
  const checks = [
    ['Долги', '#view-debts', (t) => t.includes('Долги') || t.includes('рассроч')],
    // «Деньги» — зарплата, регулярные, банки (3 карточки). «Настройки» после распила
    // содержат бэкап + синк; замок рисуется только при заведённом ключе, поэтому >= 2.
    ['Деньги', '#view-money', null, async () => (await page.$$('#view-money h3')).length >= 3],
    ['История', '#view-history', (t) => t.includes('История')],
    ['Настройки', '#view-settings', null, async () => (await page.$$('#view-settings h3')).length >= 2],
    ['Периоды', '#view-periods', null, async () => (await page.$$('#periods .card')).length >= 1],
  ];
  for (const [label, sel, textCheck, elCheck] of checks) {
    await page.evaluate((l) => {
      const b = [...document.querySelectorAll('nav button')].find((x) => x.textContent.includes(l));
      b?.click();
    }, label);
    await page.waitForTimeout(400);
    if (elCheck) {
      if (!(await elCheck())) throw new Error(`вкладка «${label}» не отрисовалась`);
    } else {
      const txt = await page.$eval(sel, (e) => e.textContent).catch(() => '');
      if (!textCheck(txt)) throw new Error(`вкладка «${label}» пуста/неверна`);
    }
  }

  if (process.env.TRACE_PROBE === 'boot') throw new Error('Controlled trace probe after navigation');

  // Синтетический декабрь: 20 000 регулярных + 15 000 рассрочки + 5 000
  // разовых. Возврат 3 000 показан отдельно, банковского RPC нет.
  await page.evaluate(async () => {
    const { S, saveAll } = await import('/js/store.js');
    S.state.settings.startPeriod = '2026-12-15';
    S.state.regulars.push({ id: 'chart-reg', name: 'Регулярный QA', kind: 'expense',
      amount: 8000, schedule: 'end', active: true });
    S.state.installments.push({ id: 'chart-inst', name: 'Рассрочка QA', total: 19000, plan: [
      { period: '2026-12-15', amount: 6000 },
      { period: '2026-12-15', amount: 9000 },
      { period: '2027-01-15', amount: 4000 },
    ] });
    S.state.records.push(
      { id: 'chart-paid', kind: 'expense', period: '2026-12-15', amount: 12000,
        regularId: 'chart-past', name: 'Оплачен QA', paid: true },
      { id: 'chart-once', kind: 'expense', period: '2026-12-31', amount: 5000, name: 'Разовый QA' },
      { id: 'chart-back', kind: 'expense', period: '2026-12-31', amount: -3000, name: 'Возврат QA' },
    );
    await saveAll();
  });
  const mainTab = page.locator('.tab[data-tab="chart"]');
  const switcher = page.locator('.period-view-switch');
  const graph = page.locator('#view-chart');
  const point = graph.getByRole('button', { name: /Декабрь 2026: 40\s000/ });
  const sum = async (label, expected) => {
    const row = graph.locator('.chart-detail-row').filter({ hasText: label });
    assert.match(await row.innerText(), expected);
  };
  await mainTab.click();
  await point.waitFor();
  assert.equal(await graph.locator('.chart-month').count(), 12, 'по умолчанию год');
  await graph.getByRole('button', { name: /Полгода/ }).click();
  assert.equal(await graph.locator('.chart-month').count(), 6);
  assert.equal(await graph.locator('.chart-lines line').count(), 3, 'в октябре и ноябре данных нет');
  assert.equal(await graph.locator('.chart-plan').count(), 3);
  await sum('Оплачено по отметкам', /12\s000/);
  await sum('Осталось оплатить', /28\s000/);
  await sum('Мне должны', /3000/);
  await sum('Расходы за вычетом', /37\s000/);

  await graph.getByRole('button', { name: /Январь 2027:/ }).click();
  await graph.getByRole('button', { name: 'Открыть платежи месяца' }).click();
  await page.waitForFunction(() => {
    const target = document.querySelector('#periods [data-drop-period="2027-01-15"]');
    if (!target) return false;
    const { top } = target.getBoundingClientRect();
    return top >= -1 && top < innerHeight;
  });
  await mainTab.click();
  await graph.getByRole('button', { name: /Январь 2027:/, pressed: true }).waitFor();
  await point.click();

  // Смена ширины оставляет тот же график, но в нижнем меню пять разделов.
  await page.setViewportSize({ width: 320, height: 840 });
  await switcher.waitFor();
  assert.equal(await page.locator('.tabbar .tab:visible').count(), 5);
  assert.equal(await switcher.getByRole('button', { name: 'График' }).getAttribute('aria-pressed'), 'true');
  assert.equal(await point.getAttribute('aria-pressed'), 'true');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await graph.getByRole('button', { name: /Квартал/ }).click();
  assert.equal(await graph.locator('.chart-month').count(), 3);
  assert.equal(await point.getAttribute('aria-pressed'), 'true');
  await graph.getByRole('button', { name: 'Вперёд на 3 мес.' }).click();
  await graph.getByRole('button', { name: /Март 2027:/, pressed: true }).waitFor();
  await graph.getByRole('button', { name: 'Назад на 3 мес.' }).click();
  assert.equal(await point.getAttribute('aria-pressed'), 'true');
  await graph.getByRole('button', { name: /Год/ }).click();
  assert.equal(await graph.locator('.chart-month').count(), 12);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await graph.getByRole('button', { name: /Июль 2026: нет данных/ }).click();
  await graph.getByRole('button', { name: /Квартал/ }).click();
  assert.equal(await graph.locator('.chart-lines .chart-plan').count(), 0);
  assert.equal(await point.getAttribute('aria-pressed'), 'true', 'выбор ближайшего месяца, если в квартале иначе нет данных');
  await graph.getByRole('button', { name: /Полгода/ }).click();
  await page.evaluate(() => localStorage.setItem('payFilter', JSON.stringify(['once'])));
  await graph.getByRole('button', { name: 'Открыть платежи месяца' }).click();
  await page.locator('#periods [data-drop-period="2026-12-31"]').getByText('Часть платежей скрыта фильтром.').waitFor();
  await page.locator('[data-pay="2026-12-31|r|chart-once"]').check();
  await page.evaluate(async () => (await import('/js/store.js')).flushLocalChanges());
  await switcher.getByRole('button', { name: 'График' }).click();
  assert.equal(await point.getAttribute('aria-pressed'), 'true');
  assert.equal(await graph.locator('.chart-month').count(), 6, 'сохраняется диапазон после возврата');
  await sum('Оплачено по отметкам', /17\s000/);
  await sum('Осталось оплатить', /23\s000/);
  await graph.getByRole('button', { name: /Ноябрь 2026: нет данных/ }).click();
  await graph.getByText('В этом месяце учёт ещё не начался.').waitFor();
  await point.click();
  await graph.getByRole('button', { name: 'Вперёд на 6 мес.' }).click();
  await graph.getByRole('button', { name: 'Назад на 6 мес.' }).click();
  assert.equal(await point.getAttribute('aria-pressed'), 'true');

  // Переоткрытие с отключённой сетью использует SW и последний статус платежа.
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise(resolve => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
    }
  });
  await context.setOffline(true);
  await page.reload({ waitUntil: 'load' });
  await switcher.getByRole('button', { name: 'График' }).click();
  await point.waitFor();
  await sum('Оплачено по отметкам', /17\s000/);
  await context.setOffline(false);

  // Отклонённая запись не должна выглядеть подтверждённой даже без синка.
  await page.evaluate(async () => {
    const { S, saveAll } = await import('/js/store.js');
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...args) {
      const tx = transaction.apply(this, args);
      if (this === S.db && args[1] === 'readwrite') queueMicrotask(() => tx.abort());
      return tx;
    };
    try {
      S.state.records.find(record => record.id === 'chart-once').paid = false;
      const failed = await saveAll().then(() => false, () => true);
      if (!failed) throw new Error('Отменённая транзакция не отклонила сохранение');
    } finally {
      IDBDatabase.prototype.transaction = transaction;
    }
  });
  await switcher.getByRole('button', { name: 'Платежи' }).click();
  await switcher.getByRole('button', { name: 'График' }).click();
  const warning = graph.getByRole('alert');
  await warning.waitFor();
  assert.match(await warning.innerText(), /Не удалось сохранить/);
  await sum('Оплачено по отметкам', /12\s000/);
  await page.evaluate(async () => (await import('/js/store.js')).saveAll());
  await point.click();
  await warning.waitFor({ state: 'hidden' });

  if (errors.length) { exitCode = 1; fail('ошибки в консоли:\n   ' + errors.join('\n   ')); }
  else console.log('✓ smoke: старт, вкладки, график на двух ширинах и повторное открытие офлайн, ошибок консоли нет');
} catch (e) {
  exitCode = 1;
  fail(e.message);
  if (errors.length) console.error('   консоль:\n   ' + errors.join('\n   '));
} finally {
  await traceFinish(context, 'boot', Boolean(exitCode));
  await browser.close();
  server.close();
}
process.exit(exitCode);
