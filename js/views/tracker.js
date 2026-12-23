import { appearance, badge, kindTabs, openOperation, stylePicker } from './operation.js';
import { report, reportRange } from '../tracker-report.js';
import { S, adoptStateJSON, logChange } from '../store.js';
import { render } from '../render.js';
import { exportState } from '../db.js';
import { $, esc, uid, openModal, closeModal } from '../dom.js';
import { icon } from '../icons.js';
import { fmtMonth } from '../engine.js';
import { todayISO, fmtPeriodFull } from '../format.js';
import { balance, changeTag, linkExpense, matches, newTracker, parseCents, prepareImport, unlinkExpense } from '../tracker.js';

const today = () => todayISO(new Date());
const money = cents => (cents / 100).toLocaleString('ru-RU', { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 }) + ' ₽';
const signed = cents => (cents > 0 ? '+' : '') + money(cents);
const cancel = '<button type="button" class="btn" data-close>Отмена</button>';
const modes = { day: 'День', week: 'Неделя', month: 'Месяц', year: 'Год', custom: 'Период' };
let mode = 'month';
let anchor = today(), end = anchor;
try {
  const saved = JSON.parse(localStorage.getItem('trackerPeriod'));
  if (saved && typeof saved.mode === 'string' && Object.hasOwn(modes, saved.mode)) {
    if (saved.mode !== 'custom' && !saved.anchor) mode = saved.mode;
    else {
      const [a,b] = reportRange(saved.mode, saved.anchor, saved.end);
      if (a <= today() && (saved.mode !== 'custom' || b <= today())) {
        mode = saved.mode;
        anchor = a;
        end = b;
      }
    }
  }
} catch {}
let income = false;
let filter = '';
let showFeed = false;
let busy = false;

function modal(html) {
  openModal(html);
  $('#modal-body [data-close]').onclick = closeModal;
}

// Черновик не подменяет рабочие данные до завершения транзакции IndexedDB.
async function commit(original, change, done = () => {}, dialog = $('#modal')) {
  if (busy) return;
  if (S.state !== original) {
    dialog.close();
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
    dialog.close();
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

export function expenseCategory(item, hidden = false) {
  const t = S.state.settings.tracker;
  return t ? `<label id="expense-category" ${hidden ? 'hidden' : ''}>Категория расхода
    <select name="trackerCategory">${options(t.expenses, item?.trackerCategory, 'Выбрать при оплате')}</select></label>` : '';
}

export function categoryFields(form) {
  const select = form.elements.trackerCategory;
  return select ? { trackerCategory: select.closest('label').hidden ? '' : select.value } : {};
}

// Отдельный диалог сохраняет поля ещё не записанной операции под ним.
function manageTags(original, drafts = [], updateDraft = () => {}) {
  const counts = new Map();
  for (const row of original.settings.tracker.entries) {
    for (const tag of row.tags || []) counts.set(tag, (counts.get(tag) || 0) + 1);
  }
  const names = [...new Set([...counts.keys(), ...drafts])].sort((a,b) => a.localeCompare(b, 'ru'));
  const dialog = document.createElement('dialog');
  dialog.id = 'tag-manager';
  dialog.setAttribute('aria-labelledby', 'tag-heading');
  dialog.innerHTML = `<form class="form">
    <h3 id="tag-heading">Теги</h3>
    ${names.length ? `<label>Тег<select name="current">${names.map((name,i) =>
      `<option value="${i}">${esc(name)} (${counts.get(name) || 0})</option>`).join('')}</select></label>
      <label>Название<input name="tagName" maxlength="20" required autocomplete="off"></label>
      <p class="hint" id="tag-scope"></p>
      <div class="form-actions"><button type="button" class="btn danger" data-delete-tag>Удалить тег</button>
        <button type="submit" class="btn primary">Переименовать</button></div>` :
      '<p class="hint">Тегов пока нет. Создайте первый тег при добавлении операции.</p>'}
    <button type="button" class="icon-btn" data-close aria-label="Закрыть">${icon('x')}</button>
  </form>`;
  document.body.append(dialog);
  dialog.onclose = () => dialog.remove();
  dialog.querySelector('[data-close]').onclick = () => dialog.close();
  dialog.showModal();
  if (!names.length) return;
  const form = dialog.querySelector('form');
  const { current, tagName } = form.elements;
  const selected = () => names[current.selectedIndex];
  const submit = form.querySelector('[type=submit]');
  function validate() {
    const name = tagName.value.trim();
    submit.disabled = !name || name === selected();
    tagName.setCustomValidity(name !== selected() && names.includes(name) ? 'Такой тег уже есть.' : '');
  }
  current.onchange = () => {
    tagName.value = selected();
    const n = counts.get(selected());
    dialog.querySelector('#tag-scope').textContent = n
      ? 'Изменение затронет все периоды. Операций с этим тегом — ' + n + '. Суммы и даты сохранятся.'
      : 'Этот тег есть только в текущем черновике.';
    validate();
  };
  tagName.oninput = validate;
  current.onchange();
  async function apply(name) {
    const old = selected();
    const count = counts.get(old) || 0;
    if (name === null && !confirm(`Удалить тег «${old}»? Операций с этим тегом — ${count}. Все операции сохранятся.`)) return;
    if (!count) {
      updateDraft(old, name, original);
      dialog.close();
      return;
    }
    dialog.oncancel = event => event.preventDefault();
    form.inert = true;
    try {
      await commit(original, next => changeTag(next.settings.tracker, old, name),
        () => updateDraft(old, name, S.state), dialog);
    } finally {
      form.inert = false;
      dialog.oncancel = null;
    }
  }
  form.onsubmit = event => {
    event.preventDefault();
    if (!submit.disabled) apply(tagName.value.trim());
  };
  form.querySelector('[data-delete-tag]').onclick = () => apply(null);
}

function manageCategories(original) {
  const t = original.settings.tracker;
  modal(`<form class="form" id="tracker-categories">
    <h3>Категории</h3>
    <label>Тип<select name="kind"><option value="expenses">Расходы</option><option value="incomes">Доходы</option></select></label>
    <label>Категория<select name="current"></select></label>
    <label>Название<input name="title" required maxlength="100"></label>
    <div class="op-style"></div>
    <div class="form-actions">${cancel}<button class="btn primary">Сохранить</button></div>
    </form>`);
  const form = $('#tracker-categories');
  const f = form.elements;
  let readStyle;
  f.kind.value = income ? 'incomes' : 'expenses';
  f.kind.onchange = () => {
    f.current.innerHTML = options(t[f.kind.value], null, 'Новая категория');
    f.current.onchange();
  };
  f.current.onchange = () => {
    f.title.value = f.current.value;
    readStyle = stylePicker(form, appearance(t, f.kind.value, f.current.value));
  };
  f.kind.onchange();
  form.onsubmit = event => {
    event.preventDefault();
    const name = f.title.value.trim(), old = f.current.value, kind = f.kind.value;
    commit(original, next => {
      const ledger = next.settings.tracker;
      if (!name || (name !== old && ledger[kind].includes(name))) throw Error('Укажите уникальное название.');
      ledger.styles = (ledger.styles || []).filter(s =>
        ledger[s.kind].includes(s.name) && (s.kind !== kind || (s.name !== old && s.name !== name)));
      ledger.styles.push({ kind, name, ...readStyle() });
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
    const { tracker, added, skipped, fresh, enriched } = prepareImport(original.settings.tracker, data, today());
    modal(`<div class="form"><h3>Переезд из «Финансов»</h3>
      <p>${added ? 'Будет добавлено операций: ' + added : 'Новых операций нет'}</p>
      ${enriched ? `<p>Дополнений к оформлению и тегам: ${enriched}</p>` : ''}
      <p>Категорий в копии: ${data.expenses.length + data.incomes.length} · Без категории: ${data.uncategorized}</p>
      <p>Остаток в копии: <b>${money(data.balance)}</b></p>
      <p>После переноса: <b>${money(balance(tracker))}</b></p>
      <p class="hint">${fresh ? 'Начальный остаток заменится данными копии. В нём учтены переводы и разница с суммой операций (' + money(tracker.opening) + ').'
        : 'Добавляем только историю до ' + fmtPeriodFull(tracker.start) + '. Остаток на начало учёта уже включает её.'}</p>
      <p class="hint">Пропущено повторных или пересекающихся записей: ${skipped}. Удалено в источнике: ${data.deleted}.
      С удалённых счетов: ${data.excluded}. Переводов вне ленты: ${data.transfers}.</p>
      <p class="hint">Перед переносом сохраните зашифрованную копию .nz в настройках.</p>
      <div class="form-actions">${cancel}<button class="btn primary" id="mm-confirm" ${fresh || added || enriched ? '' : 'disabled'}>Перенести</button></div></div>`);
    $('#mm-confirm').onclick = () => commit(original, next => {
      next.settings.tracker = tracker;
    }, () => { filter = ''; anchor = end = today(); setMode('month'); });
  } catch (err) {
    alert(err.message);
  } finally {
    button.disabled = false;
    button.textContent = 'Импорт .mmbackup';
  }
}

function setMode(value) {
  mode = value;
  filter = '';
  // Текущий период следует за сегодняшним днём, выбранный прошлый остаётся на месте.
  const [from, to] = reportRange(mode, anchor, end);
  const saved = mode !== 'custom' && from <= today() && today() <= to ? { mode } : { mode, anchor, end };
  try { localStorage.setItem('trackerPeriod', JSON.stringify(saved)); } catch {}
}

function rangeTitle([a, b]) {
  if (mode === 'month') return fmtMonth(+a.slice(0,4), +a.slice(5,7));
  if (mode === 'year') return a.slice(0,4);
  if (a === b) return fmtPeriodFull(a);
  const short = day => new Date(day).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  return a.slice(0,4) === b.slice(0,4) ? short(a) + ' — ' + short(b) + ' ' + b.slice(0,4) :
    a.split('-').reverse().join('.') + ' — ' + b.split('-').reverse().join('.');
}

function canStep(step) {
  const [a,b] = reportRange(mode, anchor, end, step);
  return a.length === 10 && a >= '0001-01-01' && a <= today() && (mode !== 'custom' || b <= today());
}

function chooseDates() {
  const [a, b] = reportRange(mode, anchor, end);
  modal(`<form id="tr-dates" class="form"><h3>Выбор периода</h3>
    <label>С<input type="date" name="from" value="${a}" max="${today()}" required></label>
    <label>По<input type="date" name="to" value="${b > today() ? today() : b}" max="${today()}" required></label>
    <div class="form-actions">${cancel}<button class="btn primary">Показать</button></div></form>`);
  $('#tr-dates').onsubmit = e => {
    e.preventDefault();
    const { from, to } = e.target.elements;
    if (from.value > to.value) return alert('Конец периода раньше начала.');
    anchor = from.value;
    end = to.value;
    setMode('custom');
    closeModal();
    renderTracker();
  };
}

function dashboard(t, data, range, linked) {
  const { groups, total, rows } = data;
  const kind = income ? 'incomes' : 'expenses';
  let offset = 0;
  const slices = groups.map(([name, sum]) => {
    const { color } = appearance(t, kind, name);
    const percent = sum * 100 / total;
    const gap = groups.length === 1 ? 0 : Math.min(.36, percent / 5);
    const part = `<circle cx="100" cy="100" r="80" pathLength="100" fill="none" stroke="${color}" stroke-width="34"
      stroke-dasharray="${percent - gap} 100" stroke-dashoffset="${-offset}" data-category="${esc(name)}">
      <title>${esc(name)} · ${money(sum)}</title></circle>`;
    offset += percent;
    return part;
  });
  return `<div class="tr-report">
    ${kindTabs(income)}
    <div class="tr-period">${Object.entries(modes).map(([key, label]) =>
      `<button data-mode="${key}" aria-pressed="${key === mode}">${label}</button>`).join('')}</div>
    <div class="tr-arrows">
      <button data-step="-1" aria-label="Назад по времени" ${canStep(-1) ? '' : 'disabled'}>${icon('chevronLeft')}</button>
      <button id="tr-range">${rangeTitle(range)}</button>
      <button data-step="1" aria-label="Вперёд по времени" ${canStep(1) ? '' : 'disabled'}>${icon('chevronRight')}</button>
    </div>
    <div class="tr-content">
      <div class="tr-graphic"><div class="tr-plot">
        <svg viewBox="0 0 200 200" aria-label="По категориям">
          <circle cx="100" cy="100" r="80" fill="none" stroke="var(--border)" stroke-width="34"/>
          <circle cx="100" cy="100" r="58" fill="none" stroke="var(--border)" stroke-width="1.5" stroke-dasharray="4 2"/>
          <g transform="rotate(-90 100 100)">${slices.join('')}</g>
        </svg>
        <div class="tr-center"><span>${income ? 'Доходы' : 'Расходы'}</span><strong style="font-size:${Math.min(10, 94 / money(total).length)}cqw">${money(total)}</strong></div>
      </div>
        <button id="tracker-add" aria-label="Добавить операцию">${icon('plus')}</button>
      </div>
      <div class="tr-details">
        <div class="tr-switch"><button data-feed-tab="summary" aria-pressed="${!showFeed}">По категориям</button>
          <button data-feed-tab="feed" aria-pressed="${showFeed}">Лента · ${rows.length}</button></div>
        ${showFeed ? feed(rows, linked, t) : groups.map(([name, sum]) =>
          `<button class="tr-line" data-category="${esc(name)}">
            ${badge(appearance(t, kind, name))}<span>${esc(name)}</span>
            <small>${sum * 100 / total < .5 ? '&lt;1' : Math.round(sum * 100 / total)}%</small><b>${money(sum)}</b></button>`).join('') ||
          '<p class="hint">За этот период нет операций.</p>'}
      </div>
    </div>

  </div>`;
}

function wireDashboard(root, original, data) {
  const t = original.settings.tracker;
  function step(n) {
    if (!canStep(n)) return;
    [anchor, end] = reportRange(mode, anchor, end, n);
    setMode(mode);
    renderTracker();
  }
  for (const b of root.querySelectorAll('[data-step]')) b.onclick = () => step(+b.dataset.step);
  for (const b of root.querySelectorAll('[data-kind]')) b.onclick = () => {
    income = b.dataset.kind === 'income';
    filter = '';
    renderTracker();
  };
  for (const b of root.querySelectorAll('[data-mode]')) b.onclick = () => {
    if (b.dataset.mode === 'custom') return chooseDates();
    anchor = end = today();
    setMode(b.dataset.mode);
    renderTracker();
  };
  $('#tr-range').onclick = chooseDates;
  const plot = $('.tr-plot');
  let start;
  plot.ontouchstart = e => { start = e.touches.length === 1 ? e.touches[0] : null; };
  plot.ontouchend = e => {
    if (!start) return;
    const dx = e.changedTouches[0].clientX - start.clientX;
    if (Math.abs(dx) > 55 && Math.abs(dx) > 2 * Math.abs(e.changedTouches[0].clientY - start.clientY))
      step(dx < 0 ? 1 : -1);
  };
  $('#tr-tags').onclick = () => manageTags(original);
  $('#tr-categories').onclick = () => manageCategories(original);
  for (const b of root.querySelectorAll('[data-feed-tab]')) b.onclick = () => {
    showFeed = b.dataset.feedTab === 'feed';
    filter = '';
    renderTracker();
  };
  for (const b of root.querySelectorAll('[data-category], [data-clear]')) b.onclick = () => {
    showFeed = true;
    filter = b.dataset.category || '';
    renderTracker();
    $('.tr-details').scrollIntoView({ block: 'nearest' });
  };
  function edit(entry) {
    if (entry && original.records.some(r => r.trackerId === entry.id))
      return alert('Операция связана с платежом. Сначала снимите отметку оплаты в «Периодах».');
    let current = original;
    openOperation(t, entry, today(), income, row => {
      commit(current, next => {
        const entries = next.settings.tracker.entries;
        if (entry && entry.date < t.start && row.date >= t.start)
          throw Error('Историю до начала учёта нельзя перенести через границу начального остатка.');
        if (!row.note) delete row.note;
        row.id = entry?.id || uid('op');
        if (entry) entries[entries.findIndex(e => e.id === entry.id)] = row;
        else entries.unshift(row);
      }, () => {
        const [a, b] = reportRange(mode, anchor, end);
        if (row.date < a || row.date > b) {
          anchor = end = row.date;
          setMode(mode === 'custom' ? 'day' : mode);
        }
        income = row.cents > 0;
        filter = '';
      });
    }, () => {
      if (!confirm('Удалить операцию на ' + money(Math.abs(entry.cents)) + '?')) return;
      commit(current, next => {
        const tracker = next.settings.tracker;
        tracker.entries = tracker.entries.filter(e => e.id !== entry.id);
      }, () => { filter = ''; });
    }, (names, refresh) => manageTags(current, names, (old, name, state) => {
      current = state;
      refresh(old, name);
    }));
  }
  $('#tracker-add').onclick = () => edit(null);
  const byId = new Map(data.rows.map(e => [e.id,e]));
  for (const b of root.querySelectorAll('[data-entry]')) b.onclick = () => edit(byId.get(b.dataset.entry));
}

function feed(entries, linked, t) {
  const groups = new Map();
  for (const e of entries) {
    if (filter && e.category !== filter) continue;
    if (!groups.has(e.date)) groups.set(e.date, []);
    groups.get(e.date).push(e);
  }
  return `<div class="card tracker-feed"><div class="tracker-row"><h3>Операции</h3>
    ${filter ? `<button class="btn small" data-clear>${esc(filter)} ×</button>` : ''}</div>
    ${groups.size ? [...groups.keys()].sort().reverse().map(date => {
      const rows = groups.get(date);
      return `<div class="tracker-row tr-day"><span>${date === today() ? 'Сегодня, ' : ''}${fmtPeriodFull(date)}</span>
        <span>${signed(rows.reduce((total, e) => total + e.cents, 0))}</span></div>
        ${rows.map(e => {
          const payment = linked.get(e.id);
          const detail = [payment && payment.name + ' · из «Периодов»', e.tags?.map(tag => '#' + tag).join(' '), e.note].filter(Boolean).join(' · ');
          return `<button class="tr-line" data-entry="${esc(e.id)}">
            ${badge(appearance(t, income ? 'incomes' : 'expenses', e.category))}
            <span>${esc(e.category)}${detail ? `<small>${esc(detail)}</small>` : ''}</span>
            <b class="${e.cents > 0 ? 'tr-in' : ''}">${signed(e.cents)}</b></button>`;
        }).join('')}`;
    }).join('') : '<p class="hint">Нет операций за выбранный период.</p>'}</div>`;
}

export function renderTracker() {
  const original = S.state;
  const t = original.settings.tracker;
  const root = $('#view-tracker');
  const range = reportRange(mode, anchor, end);
  const data = t && report(t.entries, range, income);
  if (filter && !data?.groups.some(([name]) => name === filter)) filter = '';
  const linked = new Map(original.records.filter(r => r.trackerId).map(r => [r.trackerId, r]));
  root.innerHTML = `<div class="section-head"><h2>Траты</h2>${t ? `<div class="tr-balance">Остаток на сегодня<strong id="tracker-balance">${money(balance(t))}</strong></div>` : ''}</div>
    ${!t ? `<form id="tracker-start" class="card form">
      <h3>Основной счёт</h3>
      <label>Первый день учёта<input type="date" name="date" value="${today()}" max="${today()}" required></label>
      <label>Остаток на начало дня, ₽<input name="opening" value="0" inputmode="decimal" required></label>
      <button class="btn primary">Начать учёт</button>
      <p class="hint">Уже ведёте учёт в «Финансах»? Выберите копию ниже, чтобы перенести остаток и историю.</p></form>` :
      dashboard(t, data, range, linked)}
    <div class="tracker-tools">
      ${t ? '<button class="btn small" id="tr-categories">Категории</button><button class="btn small" id="tr-tags">Теги</button>' : ''}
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
  wireDashboard(root, original, data);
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
  const source = payment.regularId ? original.regulars.find(r => r.id === payment.regularId)
    : original.installments.find(i => i.id === payment.installmentId);
  const remembered = source ? source.trackerCategory : payment.trackerCategory;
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
