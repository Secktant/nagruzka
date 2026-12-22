import { S, adoptStateJSON, logChange } from '../store.js';
import { render } from '../render.js';
import { exportState } from '../db.js';
import { $, esc, uid, openModal, closeModal } from '../dom.js';
import { icon } from '../icons.js';
import { fmtMonth, fmtPeriod } from '../engine.js';
import { todayISO, fmtPeriodFull } from '../format.js';
import { balance, linkExpense, matches, newTracker, parseCents, prepareImport, unlinkExpense } from '../tracker.js';

const today = () => todayISO(new Date());
const money = cents => (cents / 100).toLocaleString('ru-RU', { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 }) + ' ₽';
const signed = cents => (cents > 0 ? '+' : '') + money(cents);
const amountText = cents => String(cents / 100).replace('.', ',');
const cancel = '<button type="button" class="btn" data-close>Отмена</button>';
let month = today().slice(0, 7);
let filter = '';
let showFeed = false;
let busy = false;

function modal(html) {
  openModal(html);
  $('#modal-body [data-close]').onclick = closeModal;
}

// Черновик не подменяет рабочие данные до завершения транзакции IndexedDB.
async function commit(original, change, done = () => {}) {
  if (busy) return;
  if (S.state !== original) {
    closeModal();
    render();
    alert('Данные изменились. Повторите действие.');
    return;
  }
  busy = true;
  try {
    const next = structuredClone(original);
    change(next);
    const json = exportState(next);
    // Supabase принимает до 2 млн символов base64, включая IV и тег AES-GCM.
    if (4 * Math.ceil((new TextEncoder().encode(json).length + 28) / 3) > 2000000)
      throw Error('Снимок превышает лимит синхронизации. Изменения отменены.');
    await adoptStateJSON(json);
    closeModal();
    done();
    render();
  } catch (err) {
    alert('Не удалось сохранить изменения. ' + err.message);
  } finally {
    busy = false;
  }
}

function dateField(value, min) {
  return `<label>Дата<input type="date" required name="date" min="${min}" max="${today()}" value="${value}"></label>`;
}

function options(names, selected, label = 'Категория') {
  return `<option value="">${label}</option>` + names.map(name =>
    `<option value="${esc(name)}" ${name === selected ? 'selected' : ''}>${esc(name)}</option>`).join('');
}

function formHTML(t, entry, inline = false) {
  const income = entry?.cents > 0;
  const names = income ? t.incomes : t.expenses;
  return `<form class="form tracker-form" id="${inline ? 'tracker-entry' : 'tracker-edit'}">
    ${inline ? '' : `<h3>${entry ? 'Изменить операцию' : 'Новая операция'}</h3>`}
    <div class="tracker-kinds">
      <button type="button" data-kind="expense" aria-pressed="${!income}">Расход</button>
      <button type="button" data-kind="income" aria-pressed="${income}">Доход</button>
    </div>
    <div class="tracker-inputs">
      <input name="amount" required inputmode="decimal" aria-label="Сумма в рублях" placeholder="Сумма, ₽"
        value="${entry ? amountText(Math.abs(entry.cents)) : ''}">
      <select name="category" aria-label="Категория" required>${options(names, entry?.category)}</select>
      ${inline ? '<button class="btn primary">Добавить</button>' : ''}
    </div>
    <details ${inline ? '' : 'open'}>
      <summary>Дата и комментарий</summary>
      ${dateField(entry?.date || today(), entry && entry.date < t.start ? entry.date : t.start)}
      <label>Комментарий<input name="note" maxlength="4096" placeholder="Необязательно" value="${esc(entry?.note || '')}"></label>
    </details>
    ${inline ? '' : `<div class="form-actions">${entry ? '<button type="button" class="btn danger" data-delete>Удалить</button>' : ''}
      <span class="spacer"></span>${cancel}<button class="btn primary">${entry ? 'Сохранить' : 'Добавить'}</button></div>`}
  </form>`;
}

function wireEntry(form, original, entry) {
  const t = original.settings.tracker;
  const f = form.elements;
  let income = entry?.cents > 0;
  const kinds = form.querySelectorAll('[data-kind]');
  for (const button of kinds) button.onclick = () => {
    income = button.dataset.kind === 'income';
    for (const other of kinds) other.setAttribute('aria-pressed', String(other === button));
    f.category.innerHTML = options(income ? t.incomes : t.expenses);
    f.amount.focus();
  };
  if (entry) form.querySelector('[data-delete]').onclick = () => {
    if (!confirm('Удалить операцию на ' + money(Math.abs(entry.cents)) + '?')) return;
    commit(original, next => {
      const tracker = next.settings.tracker;
      tracker.entries = tracker.entries.filter(e => e.id !== entry.id);
    }, () => { filter = ''; });
  };
  form.onsubmit = event => {
    event.preventDefault();
    const date = f.date.value;
    const category = f.category.value;
    const note = f.note.value.trim();
    commit(original, next => {
      const amount = parseCents(f.amount.value);
      if (amount <= 0) throw Error('Введите положительную сумму.');
      const row = { id: entry?.id || uid('op'), date, category, cents: income ? amount : -amount };
      if (note) row.note = note;
      const entries = next.settings.tracker.entries;
      if (entry && entry.date < t.start && date >= t.start)
        throw Error('Историю до начала учёта нельзя перенести через границу начального остатка.');
      if (entry) entries[entries.findIndex(e => e.id === entry.id)] = row;
      else entries.unshift(row);
    }, () => {
      month = date.slice(0, 7);
      showFeed = true;
      filter = '';
      if (form.id === 'tracker-entry') requestAnimationFrame(() => $('#tracker-entry [name=amount]')?.focus());
    });
  };
}

function manageCategories(original) {
  const t = original.settings.tracker;
  modal(`<form class="form" id="tracker-categories">
    <h3>Категории</h3>
    <label>Тип<select name="kind"><option value="expenses">Расходы</option><option value="incomes">Доходы</option></select></label>
    <label>Категория<select name="current"></select></label>
    <label>Название<input name="title" required maxlength="100"></label>
    <div class="form-actions">${cancel}<button class="btn primary">Сохранить</button></div>
    </form>`);
  const form = $('#tracker-categories');
  const f = form.elements;
  f.kind.onchange = () => {
    f.current.innerHTML = options(t[f.kind.value], null, 'Новая категория');
    f.title.value = '';
  };
  f.current.onchange = () => { f.title.value = f.current.value; };
  f.kind.onchange();
  form.onsubmit = event => {
    event.preventDefault();
    const name = f.title.value.trim(), old = f.current.value, kind = f.kind.value;
    commit(original, next => {
      const ledger = next.settings.tracker;
      if (!name || (name !== old && ledger[kind].includes(name))) throw Error('Укажите уникальное название.');
      if (!old) ledger[kind].push(name);
      else {
        ledger[kind][ledger[kind].indexOf(old)] = name;
        for (const e of ledger.entries) {
          if ((e.cents > 0) === (kind === 'incomes') && e.category === old) e.category = name;
        }
        if (kind === 'expenses') {
          for (const r of [...next.records, ...next.regulars, ...next.installments])
            if (r.trackerCategory === old) r.trackerCategory = name;
        }
      }
    }, () => { filter = ''; });
  };
}

function readBackup(file) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../mm-worker.js', import.meta.url));
    const timer = setTimeout(fail, 30000);
    function finish() { clearTimeout(timer); worker.terminate(); }
    function fail() { finish(); reject(Error('Не удалось прочитать .mmbackup. Нужна целая копия «Финансов» с одним действующим рублёвым счётом.')); }
    worker.onerror = fail;
    worker.onmessage = ({ data }) => {
      if (!data.data) return fail();
      finish();
      resolve(data.data);
    };
    worker.postMessage(file);
  });
}

async function preview(original, input) {
  const file = input.files[0];
  if (!file) return;
  input.value = '';
  const button = $('#mm-open');
  button.disabled = true;
  button.textContent = 'Читаем копию…';
  try {
    const data = await readBackup(file);
    if (S.state !== original || !input.isConnected || S.view.tab !== 'tracker' || $('#modal').open) {
      alert('Экран или данные изменились. Повторите выбор копии.');
      return;
    }
    const { tracker, added, skipped, fresh } = prepareImport(original.settings.tracker, data, today());
    modal(`<div class="form"><h3>Переезд из «Финансов»</h3>
      <p>${added ? 'Будет добавлено операций: ' + added : 'Новых операций нет'}</p>
      <p>Категорий в копии: ${data.expenses.length + data.incomes.length} · Без категории: ${data.uncategorized}</p>
      <p>Остаток в копии: <b>${money(data.balance)}</b></p>
      <p>После переноса: <b>${money(balance(tracker))}</b></p>
      <p class="hint">${fresh ? 'Начальный остаток заменится данными копии. В нём учтены переводы и разница с суммой операций (' + money(tracker.opening) + ').'
        : 'Добавляем только историю до ' + fmtPeriodFull(tracker.start) + '. Остаток на начало учёта уже включает её.'}</p>
      <p class="hint">Пропущено повторных или пересекающихся записей: ${skipped}. Удалено в источнике: ${data.deleted}.
      С удалённых счетов: ${data.excluded}. Переводов вне ленты: ${data.transfers}.</p>
      <p class="hint">Перед переносом сохраните зашифрованную копию .nz в настройках.</p>
      <div class="form-actions">${cancel}<button class="btn primary" id="mm-confirm" ${fresh || added ? '' : 'disabled'}>Перенести</button></div></div>`);
    $('#mm-confirm').onclick = () => commit(original, next => {
      next.settings.tracker = tracker;
    }, () => { filter = ''; month = today().slice(0, 7); });
  } catch (err) {
    alert(err.message);
  } finally {
    button.disabled = false;
    button.textContent = 'Импорт .mmbackup';
  }
}

function monthBar() {
  const [year, m] = month.split('-').map(Number);
  return `<div class="month-nav">
    <button data-step="-1" aria-label="Предыдущий месяц трат">${icon('chevronLeft')}</button>
    <label class="tracker-month">${fmtMonth(year, m)}
      <input type="month" aria-label="Месяц трат" value="${month}" max="${today().slice(0, 7)}"></label>
    <button data-step="1" aria-label="Следующий месяц трат" ${month >= today().slice(0,7) ? 'disabled' : ''}>${icon('chevronRight')}</button>
    </div>`;
}

function summary(t, entries) {
  let income = 0, spent = 0;
  const totals = new Map();
  for (const e of entries) {
    if (e.cents > 0) income += e.cents;
    else {
      spent -= e.cents;
      totals.set(e.category, (totals.get(e.category) || 0) - e.cents);
    }
  }
  const sorted = [...totals].sort((a, b) => b[1] - a[1]);
  const color = name => `var(--tc${t.expenses.indexOf(name) % 6})`;
  return `<div class="card tracker-total">
      <span class="hint">Остаток на сегодня</span><strong id="tracker-balance">${money(balance(t))}</strong>
      <div class="tracker-row"><span>Доходы за месяц<b class="tr-in">${signed(income)}</b></span>
      <span>Расходы за месяц<b class="tr-out">${signed(-spent)}</b></span></div>
    </div>
    <div class="card tracker-breakdown"><h3>Куда ушли деньги</h3>
      ${spent ? `<div class="tr-strip">${sorted.map(([name, value]) =>
        `<i style="flex:${value};background:${color(name)}"></i>`).join('')}</div>` : '<p class="hint">За месяц расходов пока нет.</p>'}
      ${sorted.map(([name, value]) => `<button class="tr-line" data-category="${esc(name)}" aria-pressed="${filter === name}">
        <i style="background:${color(name)}"></i><span>${esc(name)}</span>
        <small>${Math.round(value * 100 / spent)}%</small><b>${money(value)}</b></button>`).join('')}
    </div>`;
}

function feed(entries, linked) {
  const groups = new Map();
  for (const e of entries) {
    if (filter && (e.cents > 0 || e.category !== filter)) continue;
    if (!groups.has(e.date)) groups.set(e.date, []);
    groups.get(e.date).push(e);
  }
  return `<div class="card tracker-feed"><div class="tracker-row"><h3>Операции</h3>
    ${filter ? `<button class="btn small" data-clear>${esc(filter)} ×</button>` : ''}</div>
    ${groups.size ? [...groups.keys()].sort().reverse().map(date => {
      const rows = groups.get(date);
      return `<div class="tracker-row tr-day"><span>${date === today() ? 'Сегодня, ' : ''}${fmtPeriod(date)}</span>
        <span>${signed(rows.reduce((total, e) => total + e.cents, 0))}</span></div>
        ${rows.map(e => {
          const payment = linked.get(e.id);
          const detail = [payment && payment.name + ' · из «Периодов»', e.note].filter(Boolean).join(' · ');
          return `<button class="tr-line" data-entry="${esc(e.id)}">
            <span class="tr-sign ${e.cents > 0 ? 'tr-in' : 'tr-out'}">${e.cents > 0 ? '↙' : '↗'}</span>
            <span>${esc(e.category)}${detail ? `<small>${esc(detail)}</small>` : ''}</span>
            <b class="${e.cents > 0 ? 'tr-in' : ''}">${signed(e.cents)}</b></button>`;
        }).join('')}`;
    }).join('') : '<p class="hint">Нет операций за выбранный месяц.</p>'}</div>`;
}

export function renderTracker() {
  const original = S.state;
  const t = original.settings.tracker;
  const root = $('#view-tracker');
  const entries = t?.entries.filter(e => e.date.startsWith(month + '-'));
  if (filter && !entries?.some(e => e.category === filter && e.cents < 0)) filter = '';
  const linked = new Map(original.records.filter(r => r.trackerId).map(r => [r.trackerId, r]));
  root.innerHTML = `<div class="section-head"><h2>Траты</h2>${t ? monthBar() : ''}</div>
    ${!t ? `<form id="tracker-start" class="card form">
      <h3>Основной счёт</h3>
      <label>Первый день учёта<input type="date" name="date" value="${today()}" max="${today()}" required></label>
      <label>Остаток на начало дня, ₽<input name="opening" value="0" inputmode="decimal" required></label>
      <button class="btn primary">Начать учёт</button>
      <p class="hint">Уже ведёте учёт в «Финансах»? Выберите копию ниже, чтобы перенести остаток и историю.</p></form>` :
      `<div class="tracker-layout" data-feed="${showFeed}">
        <div class="card tracker-quick">${formHTML(t, null, true)}</div>
        ${summary(t, entries)}
        <button class="btn primary" id="tracker-add">${icon('plus')} Добавить операцию</button>
        <div class="tracker-kinds tr-switch">
          <button type="button" aria-pressed="${!showFeed}" data-feed-tab="summary">Сводка</button>
          <button type="button" aria-pressed="${showFeed}" data-feed-tab="feed">Лента</button>
        </div>
        ${feed(entries, linked)}
      </div>`}
    <div class="tracker-tools">
      ${t ? '<button class="btn small" id="tr-categories">Категории</button>' : ''}
      <button class="btn small" id="mm-open">Импорт .mmbackup</button>
      <input hidden type="file" id="mm-file">
    </div>`;
  $('#mm-open').onclick = () => $('#mm-file').click();
  $('#mm-file').onchange = e => preview(original, e.target);
  if (!t) {
    $('#tracker-start').onsubmit = e => {
      e.preventDefault();
      const f = e.target.elements;
      commit(original, next => { next.settings.tracker = newTracker(f.date.value, parseCents(f.opening.value)); });
    };
    return;
  }
  function selectMonth(value) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(value) || value > today().slice(0,7)) return;
    month = value;
    filter = '';
    renderTracker();
  }
  root.querySelector('input[type=month]').onchange = e => selectMonth(e.target.value);
  for (const b of root.querySelectorAll('[data-step]')) b.onclick = () => {
    const [year, m] = month.split('-').map(Number);
    selectMonth(todayISO(new Date(year, m - 1 + Number(b.dataset.step), 1)).slice(0,7));
  };
  $('#tr-categories').onclick = () => manageCategories(original);
  for (const b of root.querySelectorAll('[data-feed-tab]')) b.onclick = () => {
    showFeed = b.dataset.feedTab === 'feed';
    filter = '';
    renderTracker();
  };
  wireEntry($('#tracker-entry'), original);
  function edit(entry) {
    if (entry && linked.has(entry.id)) {
      alert('Операция связана с платежом. Сначала снимите отметку оплаты в «Периодах».');
      return;
    }
    modal(formHTML(t, entry));
    wireEntry($('#tracker-edit'), original, entry);
    $('#tracker-edit [name=amount]').focus();
  }
  $('#tracker-add').onclick = () => edit(null);
  for (const b of root.querySelectorAll('[data-entry]')) b.onclick = () => edit(entries.find(e => e.id === b.dataset.entry));
  for (const b of root.querySelectorAll('[data-category], [data-clear]')) b.onclick = () => {
    showFeed = true;
    filter = filter === b.dataset.category ? '' : b.dataset.category || '';
    renderTracker();
  };
}

// Один снимок содержит и отметку оплаты, и ссылку на расход.
export function trackPayment(period, payment, checked) {
  const original = S.state;
  const t = original.settings.tracker;
  const cents = Math.round(payment.amount * 100);
  function save(date, category, existingId) {
    commit(original, next => {
      let record = next.records.find(r => r.id === payment.id);
      if (payment.virtual) {
        record = { id: uid('m'), period, kind: 'expense', name: payment.name, amount: payment.amount, bank: payment.bank };
        if (payment.regularId) record.regularId = payment.regularId;
        if (payment.installmentId) record.installmentId = payment.installmentId;
        next.records.push(record);
      }
      record.paid = checked;
      if (!checked) unlinkExpense(next, record);
      else if (category) linkExpense(next, record, date, category, existingId);
      logChange('record', checked ? 'paid' : 'unpaid', record, undefined, next);
    });
  }
  if (!checked) {
    if (payment.trackerId === 'pay:' + payment.id && !confirm('Снять оплату и удалить созданный из неё расход?')) return;
    save();
    return;
  }
  const remembered = payment.trackerCategory ||
    original.regulars.find(r => r.id === payment.regularId)?.trackerCategory ||
    original.installments.find(i => i.id === payment.installmentId)?.trackerCategory;
  modal(`<form id="tracker-pay" class="form">
    <h3>${esc(payment.name)} · ${money(cents)}</h3>
    ${dateField(today(), t.start)}
    <label>Категория расхода<select name="category" required>${options(t.expenses, remembered)}</select></label>
    <div id="tr-matches"></div>
    <div class="form-actions kf-actions">${cancel}<button type="button" class="btn" id="tr-skip">Без записи</button>
    <button class="btn primary" id="tr-create">Записать расход</button></div>
    </form>`);
  const f = $('#tracker-pay');
  const { date, category } = f.elements;
  function update() {
    const candidates = matches(original, cents, category.value, date.value);
    $('#tr-matches').innerHTML = candidates.length ? `<b>Уже записано?</b>
      <p class="hint">Выберите операцию для связи. Остаток сохранится.</p>
      ${candidates.map((e, i) => `<button class="tr-line" type="button" data-match="${i}">
        <span>${fmtPeriodFull(e.date)} · ${esc(e.category)}${e.note ? `<small>${esc(e.note)}</small>` : ''}</span>
        <b>${money(cents)} · Связать</b></button>`).join('')}` : '';
    for (const b of f.querySelectorAll('[data-match]')) b.onclick = () => {
      if (f.reportValidity()) save(date.value, category.value, candidates[Number(b.dataset.match)].id);
    };
    $('#tr-create').textContent = candidates.length ? 'Создать отдельный расход' : 'Записать расход';
  }
  f.oninput = update;
  f.onchange = update;
  update();
  $('#tr-skip').onclick = () => save();
  f.onsubmit = e => {
    e.preventDefault();
    if ($('#tr-matches button') && !confirm('Есть похожая операция. Записать ещё один расход?')) return;
    save(date.value, category.value);
  };
}
