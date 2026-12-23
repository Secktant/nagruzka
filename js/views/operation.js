import { $, esc, openModal, closeModal } from '../dom.js';
import { icon } from '../icons.js';
import { parseCents } from '../tracker.js';
import { calculate, shiftDay } from '../tracker-report.js';

// В снимке только ключ значка. Все контуры — локальные.
const paths = {
  products: 'M2 10h20l-3 10H5z M7 10l3-6m7 6-3-6m-5 10v3m6-3v3',
  cafe: 'M4 3v6a3 3 0 0 0 6 0V3M7 3v18M19 21V3q-5 2-5 11h5',
  transport: 'M5 19h14V6q0-3-4-3H9Q5 3 5 6zM5 7h14M5 13h14M8 16h1m6 0h1M7 19v2m10-2v2',
  home: 'M2 11l10-8 10 8m-17-2v12h5v-7h4v7h5V9',
  key: 'M10 14a6 6 0 1 1 4 0v6l-2 2-3-3 2-2-2-2zM12 7v1',
  brush: 'M4 4h16v8h-6v7a2 2 0 0 1-4 0v-7H4zM4 9h16m-5-5v2',
  toilet: 'M3 3h5v10H3zM8 10h13q0 6-5 7l1 4H9l1-4q-2-1-2-4M8 13h12',
  mobile1: 'M6 3h12v18H6zM10 6h4m-3 12h2',
  heart: 'M12 21L3 12A5.7 5.7 0 0 1 12 5a5.7 5.7 0 0 1 9 7z',
  sport: 'M2 10v4m3-7v10m14-10v10m3-7v4M5 12h14',
  travels: 'M2 15v-3l8-5V4q2-5 4 0v3l8 5v3l-8-2v4l2 2v2l-4-1-4 1v-2l2-2v-4z',
  present: 'M3 8h18v5H3zM5 13v8h14v-8M12 21V8C1 8 8-3 12 8c4-11 11 0 0 0',
  education: 'M2 8l10-5 10 5-10 5zM6 11v6q6 5 12 0v-6m4-3v8',
  payment: 'M2 5h20v14H2zM2 10h20M6 15h4',
  bank: 'M2 9l10-6 10 6zM5 12v6m7-6v6m7-6v6M3 21h18',
  bill: 'M5 3h14v18l-4-2-3 2-3-2-4 2zM9 8h6m-6 5h4',
  electronics: 'M3 4h18v13H3zM12 17v4m-4 0h8',
  other: 'M3 4h7v7H3zM14 4h7v7h-7zM3 15h7v6H3zM14 15h7v6h-7z',
};
const labels = ['Продукты','Кафе','Транспорт','Дом','Ключ','Ремонт','ЖКХ','Телефон','Здоровье',
  'Спорт','Путешествия','Подарок','Учёба','Карта','Банк','Счёт','Техника','Прочее'];
const aliases = new Map(Object.entries({
  market:'products', coffee_cup:'cafe', building:'home', family:'heart', coins1:'payment',
  book:'education', investing:'bank', prepaid:'payment', piggy_bank:'bank', sale:'bill',
  sneakers:'sport', camping:'travels', console:'electronics', headphones:'electronics',
}));
const defaults = new Map(Object.entries({
  Продукты:'products', Кафе:'cafe', Транспорт:'transport', Дом:'home', Связь:'mobile1',
  Здоровье:'heart', Зарплата:'payment', ЖКХ:'toilet', Ипотека:'key', Ремонт:'brush',
}));
export const palette = ['#60b5ef','#f28c58','#44cbbe','#b597ef','#f0bb4d','#f0798b','#8799ae','#6ab57e','#397bdd','#ed67b4','#ab9467','#87cae3'];
const symbolFor = key => Object.hasOwn(paths, key) ? key : aliases.get(key) || 'other';
export function appearance(t, kind, name) {
  const saved = t.styles?.find(s => s.kind === kind && s.name === name);
  const index = t[kind].indexOf(name);
  return {
    color: /^#[a-f0-9]{6}$/i.test(saved?.color) ? saved.color : palette[(index < 0 ? t[kind].length : index) % palette.length],
    symbol: symbolFor(saved?.symbol || defaults.get(name)),
  };
}

export function badge({ color, symbol }) {
  const [r,g,b] = color.slice(1).match(/../g).map(n => parseInt(n,16));
  const ink = r*.299 + g*.587 + b*.114 > 155 ? '#102132' : '#fff';
  return `<span class="op-badge" style="background:${color};color:${ink}"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[symbol]}"/></svg></span>`;
}

export function stylePicker(form, initial) {
  const picker = form.querySelector('.op-style');
  picker.innerHTML = `<label>Цвет</label><div class="op-palette">
    ${palette.map(c => `<button type="button" aria-label="${c}" data-color="${c}" style="background:${c}"></button>`).join('')}
    <input aria-label="Свой цвет" type="color" name="color" value="${initial.color}"></div>
    <label>Значок</label><div class="op-symbols">${Object.keys(paths).map((key,i) =>
      `<button type="button" data-symbol="${key}" aria-label="${labels[i]}"></button>`).join('')}</div>`;
  let symbol = initial.symbol;
  const field = form.elements.color;
  function draw() {
    for (const b of picker.querySelectorAll('[data-color]')) b.setAttribute('aria-pressed', String(b.dataset.color === field.value));
    for (const b of picker.querySelectorAll('[data-symbol]')) {
      b.innerHTML = badge({ color: field.value, symbol: b.dataset.symbol });
      b.setAttribute('aria-pressed', String(b.dataset.symbol === symbol));
    }
  }
  picker.onclick = e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.color) field.value = b.dataset.color;
    if (b.dataset.symbol) symbol = b.dataset.symbol;
    draw();
  };
  field.oninput = draw;
  draw();
  return () => ({ color: field.value, symbol });
}

export function kindTabs(income) {
  return `<div class="op-kinds">
    <button type="button" data-kind="expense" aria-pressed="${!income}">Расходы</button>
    <button type="button" data-kind="income" aria-pressed="${income}">Доходы</button>
  </div>`;
}

function tagsEditor(form, t, entry, manage) {
  const selected = new Set(entry?.tags);
  const names = [...new Set([...selected, ...t.entries.flatMap(e => e.tags || [])])];
  const list = form.querySelector('.op-tags');
  const input = form.elements.tag;
  function draw() {
    const query = input.value.trim().toLowerCase();
    const options = names.filter(tag => tag.toLowerCase().includes(query));
    list.innerHTML = options.map(name => `<button type="button" data-tag="${esc(name)}" aria-pressed="${selected.has(name)}">${esc(name)}</button>`).join('');
    form.querySelector('#tag-add').disabled = !query;
  }
  list.onclick = e => {
    const name = e.target.dataset.tag;
    if (!name) return;
    if (selected.has(name)) selected.delete(name); else selected.add(name);
    input.value = '';
    draw();
  };
  function add() {
    const name = input.value.trim();
    if (!name) return;
    if (!names.includes(name)) names.unshift(name);
    selected.add(name);
    input.value = '';
    draw();
  }
  input.oninput = draw;
  input.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); add(); } };
  form.querySelector('#tag-add').onclick = add;
  form.querySelector('#tag-manage').onclick = () => manage(names, (old, name) => {
    const i = names.indexOf(old);
    if (name === null) names.splice(i, 1);
    else names[i] = name;
    if (selected.delete(old) && name !== null) selected.add(name);
    input.value = '';
    draw();
  });
  draw();
  return () => [...selected];
}

export function openOperation(t, entry, today, income, save, remove, manage) {
  const min = entry && entry.date < t.start ? entry.date : t.start;
  const amountText = n => String(n / 100).replace('.', ',');
  const day = entry?.date || today;
  openModal(`<form id="tracker-entry" class="form">
    <div class="op-header"><button type="button" data-back aria-label="Назад">${icon('chevronLeft')}</button>
      <h3>${entry ? 'Изменение операции' : 'Добавление операции'}</h3>${kindTabs(income)}</div>
    <div class="op-sum"><input name="amount" required inputmode="decimal" aria-label="Сумма в рублях" placeholder="0"
      value="${entry ? amountText(Math.abs(entry.cents)) : ''}"><b>RUB</b>
      <button type="button" id="op-calc" aria-label="Калькулятор">${icon('calculator')}</button></div>
    <div class="op-calc" hidden>
      <select name="operator" aria-label="Действие"><option>+</option><option>−</option><option>×</option><option>÷</option></select>
      <input name="operand" inputmode="decimal" placeholder="0" aria-label="Второе число">
      <button type="button" class="btn" id="op-equal">=</button>
    </div>
    <div class="op-account"><span>Счёт</span> Основной</div>
    <div class="op-label">Категории</div><div class="op-grid"></div>
    <div class="op-days">${['Сегодня','Вчера','Позавчера'].map((label,i) => {
      const date = shiftDay(today,-i);
      return `<button type="button" data-date="${date}" ${date < min ? 'disabled' : ''}>
        ${date.slice(8)}.${date.slice(5,7)}<small>${label}</small></button>`;
    }).join('')}
    <label aria-label="Выбрать дату">${icon('calendar')}<input required type="date" name="date" min="${min}" max="${today}" value="${day}"></label></div>
    <div class="op-date"></div>
    <div class="op-label op-tag-heading">Теги<button type="button" id="tag-manage">${icon('pencil')} Изменить теги</button></div><div class="op-tags"></div>
    <div class="op-tag-input"><input name="tag" maxlength="20" placeholder="Найти или создать тег" aria-label="Тег">
    <button class="btn" type="button" id="tag-add">+ Тег</button></div>
    <label>Комментарий<input name="note" maxlength="4096" placeholder="Необязательно" value="${esc(entry?.note || '')}"></label>
    <div class="op-footer">${entry ? '<button type="button" class="btn danger" data-delete>Удалить</button>' : ''}
      <button class="btn primary" type="submit">${entry ? 'Сохранить' : 'Добавить'}</button></div>
  </form>`);
  const form = $('#tracker-entry'), f = form.elements;
  form.querySelector('[data-back]').onclick = closeModal;
  if (entry) form.querySelector('[data-delete]').onclick = remove;
  const tags = tagsEditor(form, t, entry, manage);
  let category = entry?.category || '';
  let expanded = false;
  const grid = form.querySelector('.op-grid');
  function draw() {
    const kind = income ? 'incomes' : 'expenses';
    const names = t[kind];
    const visible = expanded || names.length <= 8 ? names.slice() : names.slice(0,7);
    if (!visible.includes(category) && category) visible[6] = category;
    grid.innerHTML = visible.map(name => `<button type="button" data-choice="${esc(name)}" aria-pressed="${category === name}">
      ${badge(appearance(t, kind, name))}<span>${esc(name)}</span></button>`).join('') +
      (names.length > 8 ? `<button type="button" data-more><span class="op-badge">${icon(expanded ? 'caretUp' : 'plus')}</span>${expanded ? 'Свернуть' : 'Ещё'}</button>` : '');
    for (const b of form.querySelectorAll('[data-kind]')) b.setAttribute('aria-pressed', String((b.dataset.kind === 'income') === income));
    check();
  }
  for (const b of form.querySelectorAll('[data-kind]')) b.onclick = () => {
    if (income === (b.dataset.kind === 'income')) return;
    income = !income;
    category = '';
    expanded = false;
    draw();
  };
  grid.onclick = e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.hasAttribute('data-more')) expanded = !expanded;
    else { category = b.dataset.choice; expanded = false; }
    draw();
  };
  const calc = $('.op-calc');
  $('#op-calc').onclick = () => {
    calc.hidden = !calc.hidden;
    if (!calc.hidden) f.operand.focus();
  };
  function resolveAmount() {
    if (!calc.hidden && f.operand.value) {
      f.amount.value = amountText(calculate(f.amount.value, f.operator.value, f.operand.value));
      f.operand.value = '';
      calc.hidden = true;
    }
    return parseCents(f.amount.value);
  }
  $('#op-equal').onclick = () => {
    try { resolveAmount(); check(); } catch (err) { alert(err.message); }
  };
  function check() {
    let valid = false;
    try { valid = parseCents(f.amount.value) > 0; } catch {}
    form.querySelector('[type=submit]').disabled = !category || !valid || !f.date.validity.valid;
    let quick = false;
    for (const b of form.querySelectorAll('[data-date]')) {
      const active = b.dataset.date === f.date.value;
      b.setAttribute('aria-pressed', String(active));
      quick ||= active;
    }
    form.querySelector('.op-date').textContent = quick ? '' : f.date.value.split('-').reverse().join('.');
  }
  form.oninput = check;
  form.onchange = check;
  for (const b of form.querySelectorAll('[data-date]')) b.onclick = () => { f.date.value = b.dataset.date; check(); };
  form.onsubmit = e => {
    e.preventDefault();
    try {
      const amount = resolveAmount();
      if (!category || amount <= 0) throw Error('Укажите сумму и категорию.');
      save({ date: f.date.value, cents: income ? amount : -amount, category, tags: tags(), note: f.note.value.trim() });
    } catch (err) { alert(err.message); }
  };
  draw();
  $('#modal-body').scrollTop = 0;
  f.amount.focus({ preventScroll: true });
}
