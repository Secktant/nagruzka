import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { chromium } from 'playwright';
import { launchOptions, traceStart, traceFinish } from './browser-trace.mjs';

// Копию создаёт независимый от импортёра SQLite. Одинаковые траты с разными UID
// должны остаться двумя операциями, даже если сумма, категория и дата совпадают.
const makeBackup = mode => execFileSync('python3', ['-c', `
import io, json, pathlib, sqlite3, sys, tempfile, zipfile

with tempfile.TemporaryDirectory() as tmp:
    path = pathlib.Path(tmp, 'test.db')
    db = sqlite3.connect(path)
    db.executescript("""
        PRAGMA user_version=35;
        CREATE TABLE account(uid, currencyCode, isRemoved);
        INSERT INTO account VALUES ('a','RUB',0), ('old','RUB',1);
        CREATE TABLE account_balance(uid, value);
        INSERT INTO account_balance VALUES ('a',859950);
        CREATE TABLE category(uid, title, type, position, isRemoved);
        INSERT INTO category VALUES ('c','Связь','Expense',1,0);
        ALTER TABLE category ADD COLUMN color;
        ALTER TABLE category ADD COLUMN icon;
        UPDATE category SET color=4279312947, icon='mobile1';
        CREATE TABLE tag(uid,name,isRemoved);
        INSERT INTO tag VALUES ('tag','Тест',0);
        CREATE TABLE transfer(isRemoved);
        CREATE TABLE "transaction"(uid, date, type, amountInAccountCurrency,
                                   accountCurrencyCode, comment, created, isRemoved);
        INSERT INTO "transaction" VALUES
            ('one','2026-12-05','Expense',70025,'RUB','<img src=x>',1,0),
            ('two','2026-12-05','Expense',70025,'RUB',NULL,2,0),
            ('salary','2026-12-04','Income',1000000,'RUB',NULL,3,0),
            ('deleted','2026-12-03','Expense',100,'RUB',NULL,4,1),
            ('ignored','2026-12-02','Expense',200,'RUB',NULL,5,0);
        CREATE TABLE sync_link(entityType, entityUid, otherType, otherUid, isRemoved);
        INSERT INTO sync_link VALUES
            ('Transaction','one','Tag','tag',0), ('Transaction','one','Account','a',0), ('Transaction','two','Account','a',0),
            ('Transaction','salary','Account','a',0), ('Transaction','ignored','Account','old',0),
            ('Transaction','one','Category','c',0), ('Transaction','two','Category','c',0);
    """)
    if sys.argv[1] == 'balance-only':
        db.execute('DELETE FROM "transaction"')
        db.commit()
    db.close()
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, 'w', zipfile.ZIP_DEFLATED) as z:
        z.write(path, 'test.db')
        z.writestr('meta', json.dumps({'version': 1}))
    sys.stdout.buffer.write(bytes([8])*8 + stream.getvalue())
`, mode]);

const mime = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm',
  '.css': 'text/css', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    const file = resolve('.' + (path === '/' ? '/index.html' : path));
    if (!file.startsWith(process.cwd() + sep)) return res.writeHead(403).end();
    const content = await readFile(file);
    res.writeHead(200, { 'Content-Type': mime[extname(file)] || 'application/octet-stream',
      'Content-Security-Policy': "connect-src 'self' blob: data:" });
    res.end(content);
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
let browser;

async function scenario(name, width, test) {
  const context = await browser.newContext({ timezoneId: 'Europe/Samara', serviceWorkers: 'block',
    viewport: { width, height: 900 } });
  let failed = true;
  try {
    await traceStart(context);
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.clock.setFixedTime(new Date('2026-12-05T12:00:00+04:00'));
    await page.goto(origin);
    await page.waitForSelector('#periods .card');
    await page.evaluate(async () => {
      const { S, saveAll } = await import('/js/store.js');
      S.state.records.push({ kind: 'expense', name: 'Интернет', id: 'web', paid: false,
        period: '2026-12-15', amount: 700, bank: null });
      await saveAll();
    });
    await page.locator('.tab[data-tab=tracker]').click();
    await test(page);
    assert.deepEqual(errors, []);
    console.log('✓ ' + name);
    failed = false;
  } finally {
    await traceFinish(context, name, failed);
    await context.close();
  }
}

async function state(page) {
  return page.evaluate(async () => {
    const { S, flushLocalChanges } = await import('/js/store.js');
    await flushLocalChanges();
    return S.state;
  });
}

async function reopen(page) {
  await page.reload();
  await page.waitForSelector('#periods .card');
  await page.locator('.tab[data-tab=tracker]').click();
}

async function testBalanceOnly(page) {
  const buffer = makeBackup('balance-only');
  const upload = () => page.locator('#mm-file').setInputFiles({ name: 'balance.mmbackup',
    mimeType: 'application/octet-stream', buffer });
  await upload();
  await page.locator('#mm-confirm').click();
  await page.locator('#modal').waitFor({ state: 'hidden' });
  await reopen(page);
  const t = (await state(page)).settings.tracker;
  assert.equal(t.opening, 859950);
  assert.deepEqual(t.entries, []);
  await upload();
  await page.locator('#mm-confirm').waitFor();
  assert.equal(await page.locator('#mm-confirm').isDisabled(), true);
}

async function testImport(page) {
  const backup = makeBackup('history');
  async function upload(buffer) {
    const picker = page.waitForEvent('filechooser');
    await page.locator('#mm-open').click();
    await (await picker).setFiles({ name: 'fixture.mmbackup', mimeType: 'application/octet-stream', buffer });
  }
  const confirm = page.locator('#mm-confirm');
  const before = await state(page);
  await upload(backup);
  await confirm.waitFor();
  assert.match(await page.locator('#modal').innerText(), /Будет добавлено операций: 3/);
  await page.locator('#modal-close').click();
  assert.deepEqual(await state(page), before, 'отмена не меняет календарь и трекер');

  await upload(backup);
  await confirm.click();
  await page.locator('#modal').waitFor({ state: 'hidden' });
  await reopen(page);
  const saved = await state(page);
  assert.deepEqual(saved.records, before.records, 'импорт сохранил платёж');
  const t = saved.settings.tracker;
  assert.equal((await page.locator('#tracker-balance').innerText()).replace(/\s/g, ''), '8599,50₽');
  assert.equal(t.opening, 0);
  assert.equal(t.styles[0].color, '#112233');
  assert.deepEqual(t.entries.find(e => e.id === 'mm:one').tags, ['Тест']);
  assert.deepEqual(t.entries.map(e => e.id).sort(), ['mm:one', 'mm:salary', 'mm:two']);
  assert.deepEqual(t.entries.map(e => e.cents).sort((a, b) => a - b), [-70025, -70025, 1000000]);
  assert.equal(t.entries.find(e => e.id === 'mm:salary').category, 'Без категории');
  assert.equal(t.entries.filter(e => e.category === 'Связь').length, 2);
  await page.locator('[data-feed-tab=feed]').click();
  await page.getByText('#Тест · <img src=x>', { exact: true }).waitFor();
  assert.equal(await page.locator('#view-tracker img[src=x]').count(), 0);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

  await upload(backup);
  await confirm.waitFor();
  assert.equal(await confirm.isDisabled(), true);
  await page.locator('#modal-close').click();
  const warning = page.waitForEvent('dialog').then(async dialog => {
    await dialog.accept();
    return dialog.message();
  });
  await upload(backup.subarray(0, -8));
  assert.match(await warning, /не удалось прочитать/i);
  assert.deepEqual(await state(page), saved, 'повтор и повреждённая копия сохранили данные');

  await page.evaluate(async () => {
    const { exportState } = await import('/js/db.js');
    const { S, adoptStateJSON } = await import('/js/store.js');
    const { encryptText, decryptToText } = await import('/js/crypto.js');
    const bytes = await encryptText(exportState(S.state), 'synthetic-tracker-test', null);
    await adoptStateJSON(await decryptToText(bytes, 'synthetic-tracker-test', null));
  });
  await reopen(page);
  assert.deepEqual(await state(page), saved, 'трекер пережил восстановление .nz и перезапуск');
}

async function testTagManager(page) {
  const click = sel => page.locator(sel).click();
  const closed = () => page.locator('#tag-manager').waitFor({ state:'detached' });
  const upload = async () => {
    await page.locator('#mm-file').setInputFiles({name:'test.mmbackup', mimeType:'application/octet-stream',
      buffer:makeBackup('history')});
    await page.locator('#mm-confirm').waitFor();
  };
  await upload();
  await click('#mm-confirm');
  await page.locator('#modal').waitFor({state:'hidden'});
  const before = await state(page);
  await click('#tracker-add');
  await page.locator('#tracker-entry [name=amount]').fill('50,25');
  await page.locator('#tracker-entry [name=note]').fill('Мой черновик');
  await click('[data-choice="Связь"]');
  await click('[data-tag="Тест"]');
  await click('#tag-manage');
  const name = page.locator('#tag-manager [name=tagName]');
  await name.fill('<b>Новый</b>');
  await click('#tag-manager .primary');
  await closed();
  assert.equal(await page.locator('#tracker-entry [name=amount]').inputValue(),'50,25');
  assert.equal(await page.locator('#tracker-entry [name=note]').inputValue(),'Мой черновик');
  assert.equal(await page.locator('[data-tag="<b>Новый</b>"]').getAttribute('aria-pressed'),'true');
  assert.equal(await page.locator('.op-tags b').count(),0);
  await click('#tracker-entry .primary');
  await page.locator('#modal').waitFor({state:'hidden'});
  await reopen(page);
  const saved = await state(page);
  const tagged = saved.settings.tracker.entries.filter(e => e.tags?.includes('<b>Новый</b>'));
  assert.equal(tagged.length,2);
  assert.deepEqual(saved.records,before.records);
  await click('#tr-tags');
  assert.match(await page.locator('#tag-scope').innerText(),/2/);
  page.once('dialog',d => d.dismiss());
  await click('[data-delete-tag]');
  assert.deepEqual(await state(page),saved);
  page.once('dialog',d => d.accept());
  await click('[data-delete-tag]');
  await closed();
  await reopen(page);
  for (const e of tagged) e.tags = [];
  assert.deepEqual(await state(page),saved);
  assert.equal((await page.locator('#tracker-balance').innerText()).replace(/\s/g,''),'8549,25₽');
  await upload();
  assert.equal(await page.locator('#mm-confirm').isDisabled(),true,'повтор не возвращает удалённый тег');
}

async function testDashboard(page) {
  await page.clock.setFixedTime(new Date('2026-12-22T12:00:00+04:00'));
  await page.locator('#tracker-start [name=date]').fill('2026-12-01');
  await page.locator('#tracker-start [name=opening]').fill('10000');
  await page.locator('#tracker-start button').click();
  await page.locator('#tracker-add').waitFor();
  await page.evaluate(async () => {
    const { S, saveAll } = await import('/js/store.js');
    S.state.installments.push({ id:'test', name:'Тест', total:9000, perPeriod:3000,
      firstPeriod:'2026-12-15', plan:[{period:'2026-12-15',amount:2000},
        {period:'2026-12-31',amount:3000},{period:'2027-01-15',amount:4000}] });
    await saveAll();
  });
  const click = selector => page.locator(selector).click();
  const close = () => page.locator('#modal').waitFor({state:'hidden'});
  await click('#tr-categories');
  await page.locator('#tracker-categories [name=current]').selectOption('Дом');
  await click('[data-color="#f0798b"]');
  await click('[data-symbol="key"]');
  await click('#tracker-categories .primary');
  await close();
  await click('[data-mode=week]');
  await click('#tracker-add');
  const form = page.locator('#tracker-entry');
  await form.locator('[name=amount]').fill('1999,50');
  await click('#op-calc');
  await form.locator('[name=operand]').fill('0,50');
  await click('#op-equal');
  await click('[data-choice="Дом"]');
  await click('[data-date="2026-12-21"]');
  await form.locator('[name=tag]').fill('<b>тег</b>');
  await click('#tag-add');
  await click('#tracker-entry .primary');
  await close();
  assert.equal(await page.locator('.tr-plot circle[data-category="Дом"]').getAttribute('stroke'),'#f0798b');
  assert.equal(await page.locator('.tr-center strong').innerText().then(s => s.replace(/\s/g,'')),'2000₽');
  await click('.tr-line[data-category="Дом"]');
  await page.getByText('#<b>тег</b>', {exact:true}).waitFor();
  assert.equal(await page.locator('.tracker-feed small b').count(),0);
  await click('[data-feed-tab=summary]');
  await click('[data-mode=custom]');
  await page.locator('#tr-dates [name=from]').fill('2026-12-22');
  await click('#tr-dates .primary');
  assert.equal((await page.locator('.tr-center strong').innerText()).replace(/\s/g,''),'0₽');
  await click('[data-mode=week]');
  await click('.tab[data-tab=debts]');
  await click('[data-debt=test]');
  await page.locator('#debt-form [name=trackerCategory]').selectOption('Дом');
  await click('#debt-form .primary');
  await close();
  await click('.tab[data-tab=money]');
  await click('#add-regular');
  await page.locator('#reg-form [name=name]').fill('Связь');
  await page.locator('#reg-form [name=amount]').fill('800');
  await page.locator('#reg-form [name=trackerCategory]').selectOption('Связь');
  await click('#reg-form .primary');
  await close();
  assert.ok((await state(page)).regulars.some(r => r.trackerCategory === 'Связь'));
  await click('.tab[data-tab=periods]');
  await click('[data-add-pay="2026-12-31"]');
  await click('[data-sign=owed]');
  assert.equal(await page.locator('#expense-category').isVisible(),false);
  await click('[data-sign=expense]');
  await page.locator('#pay-form [name=trackerCategory]').selectOption('Кафе');
  await page.locator('#pay-form [name=name]').fill('Разовый');
  await page.locator('#pay-form [name=amount]').fill('750');
  await click('#pay-form .primary');
  await close();
  assert.ok((await state(page)).records.some(r => r.trackerCategory === 'Кафе'));
  await click('[data-pay="2026-12-15|v|test"]');
  assert.equal(await page.locator('#tracker-pay [name=category]').inputValue(),'Дом');
  assert.equal(await page.locator('#tracker-pay [name=date]').inputValue(),'2026-12-22');
  await click('#tracker-pay [data-match]');
  await close();
  const linked = await state(page);
  const paid = linked.records.find(r => r.installmentId === 'test');
  assert.equal(paid.trackerId,linked.settings.tracker.entries[0].id);
  await click('[data-pay="2026-12-15|r|' + paid.id + '"]');
  await page.waitForFunction(() => !document.querySelector('[data-pay^="2026-12-15|r|m-"]').checked);
  await reopen(page);
  assert.equal(await page.locator('[data-mode=week]').getAttribute('aria-pressed'),'true');
  assert.equal((await page.locator('#tracker-balance').innerText()).replace(/\s/g,''),'8000₽');
  const t = (await state(page)).settings.tracker;
  assert.equal(t.entries.length,1);
  assert.equal(t.entries[0].date,'2026-12-21');
  assert.equal(t.styles[0].symbol,'key');
  await click('[data-step="-1"]');
  const lastWeek = await page.locator('#tr-range').textContent();
  await reopen(page);
  assert.equal(await page.locator('#tr-range').textContent(), lastWeek);
}

async function testLink(page) {
  await page.locator('#tracker-start [name=opening]').fill('10000');
  await page.locator('#tracker-start [name=opening]').press('Enter');
  await page.locator('#tracker-add').click();
  const amount = page.locator('#tracker-entry [name=amount]');
  await amount.fill('700');
  await page.locator('#tracker-entry [data-choice="Связь"]').click();
  await amount.press('Enter');
  await page.locator('#tracker-balance').filter({ hasText: /9\s?300\s₽/ }).waitFor();
  const manual = (await state(page)).settings.tracker;
  assert.equal(manual.opening, 1000000);
  assert.equal(manual.entries[0].cents, -70000);
  assert.equal(manual.entries[0].category, 'Связь');
  assert.equal(manual.opening + manual.entries[0].cents, 930000);

  await page.locator('.tab[data-tab=periods]').click();
  const paid = page.locator('[data-pay="2026-12-15|r|web"]');
  await paid.click();
  await page.locator('#tracker-pay select[name=category]').selectOption({ label: 'Связь' });
  await page.locator('#tracker-pay button[data-match]').click();
  await page.locator('#modal').waitFor({ state: 'hidden' });
  const linked = await state(page);
  assert.equal(linked.records[0].paid, true);
  assert.equal(linked.records[0].trackerId, manual.entries[0].id);
  assert.deepEqual(linked.settings.tracker.entries, manual.entries);

  // Во время редактирования пришёл снимок с другого устройства с новой связью.
  await page.evaluate(async () => {
    const { S, adoptStateJSON } = await import('/js/store.js');
    const { exportState } = await import('/js/db.js');
    const { render } = await import('/js/render.js');
    const linked = exportState(S.state);
    S.state.records[0].paid = false;
    delete S.state.records[0].trackerId;
    render();
    (await import('/js/views/periods.js')).openPaymentForm('2026-12-15', 'r|web');
    await adoptStateJSON(linked, () => true);
    render();
  });
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#pay-form [name=amount]').fill('800');
  await page.locator('#pay-form button.primary').click();
  await page.locator('#modal').waitFor({ state: 'hidden' });
  assert.deepEqual((await state(page)).records, linked.records, 'устаревшая форма не меняет связанную сумму');

  await paid.click();
  await page.waitForFunction(() => !document.querySelector('[data-pay="2026-12-15|r|web"]').checked);
  assert.equal((await state(page)).records[0].paid, false);
  await reopen(page);
  const unlinked = await state(page);
  assert.equal(unlinked.records[0].paid, false);
  assert.equal(unlinked.records[0].trackerId, undefined);
  assert.deepEqual(unlinked.settings.tracker.entries, manual.entries, 'снятие оплаты оставило ручную трату');
  assert.equal(unlinked.settings.tracker.opening, manual.opening);
}

try {
  browser = await chromium.launch(launchOptions());
  await scenario('tracker-import', 320, testImport);
  await scenario('tracker-balance-only', 375, testBalanceOnly);
  await scenario('tracker-link', 1280, testLink);
  await scenario('tracker-tags', 320, testTagManager);
  await scenario('tracker-dashboard', 390, testDashboard);
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
