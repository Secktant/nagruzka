import { S, flushLocalChanges } from '../store.js';
import { render } from '../render.js';
import { fmtMoney, fmtMonth, monthNom } from '../engine.js';
import { monthIndex, monthParts, chartMonths } from '../payment-chart.js';
import { todayISO } from '../format.js';
import { icon } from '../icons.js';

const ranges = [[12, 'Год'], [6, 'Полгода'], [3, 'Квартал']];
let count = 12;
let start;
let selected;

const title = index => fmtMonth(...monthParts(index));
const today = todayISO().split('-').map(Number);
const current = monthIndex(today[0], today[1]);
const categories = [['regular', 'Регулярные', 'reg'], ['installment', 'Рассрочки', 'inst'], ['once', 'Разовые', 'once']];
const compact = new Intl.NumberFormat('ru-RU', { notation: 'compact', maximumFractionDigits: 1 });
const centerOnSelection = () => selected - Math.floor((count - 1) / 2);

function chartTop(peak) {
  const magnitude = 10 ** Math.floor(Math.log10(Math.max(1, peak)));
  return magnitude * [1, 2, 5, 10].find(step => step * magnitude >= peak * 1.1 || step === 10);
}

function plotHTML(windowMonths, max) {
  const y = month => (1 - month.total / max) * 100;
  const x = i => 100 * (i + 0.5) / windowMonths.length;
  const segments = windowMonths.slice(1).map((point, i) => {
    const prev = windowMonths[i];
    if (!point.month || !prev.month) return '';
    return `<line class="${point.index > current ? 'chart-plan' : ''}" x1="${x(i)}%" y1="${y(prev.month)}%" x2="${x(i + 1)}%" y2="${y(point.month)}%"/>`;
  }).join('');
  const points = windowMonths.map(({ index, month }) => {
    const [year, m] = monthParts(index);
    const shortMonth = monthNom(m).slice(0, 3);
    const label = `${title(index)}: ${month ? fmtMoney(month.total) : 'нет данных'}${index > current ? ', план' : ''}`;
    return `<button type="button" class="chart-month${m === 1 ? ' chart-new-year' : ''}" data-chart-month="${index}" aria-pressed="${index === selected}" aria-label="${label}">
      <span class="chart-marks" aria-hidden="true">${month ? `
        <span class="chart-point${index > current ? ' future' : ''}" style="top:${y(month)}%"></span>
        ${index === selected ? `<span class="chart-mark-value" style="top:${y(month)}%">${compact.format(month.total)}</span>` : ''}
      ` : '<span class="chart-no-point">—</span>'}</span>
      <span class="chart-month-label" aria-hidden="true">
        <span class="chart-month-name">${shortMonth}</span>
        <span class="chart-month-number">${String(m).padStart(2, '0')}</span>
        <small>${year}</small>
      </span>
    </button>`;
  }).join('');
  return `<div class="chart-grid" role="group" aria-label="Линейная диаграмма платежей в рублях">
    <div class="chart-axis" aria-hidden="true">${[max, max / 2, 0].map((n, i) =>
      `<span style="top:${i * 50}%">${compact.format(n)}</span>`).join('')}</div>
    <div class="chart-plot" data-chart-count="${windowMonths.length}" style="--chart-count:${windowMonths.length}">
      <div class="chart-rules" aria-hidden="true"><i></i><i></i><i></i></div>
      <svg class="chart-lines" aria-hidden="true">${segments}</svg>
      ${points}
    </div>
  </div>`;
}

function differenceHTML(month, before) {
  if (month.periods !== 2 || before?.periods !== 2 || month.total === before.total) return '';
  const delta = month.total - before.total;
  const [key, label] = categories.reduce((best, category) =>
    Math.abs(month[category[0]] - before[category[0]]) > Math.abs(month[best[0]] - before[best[0]]) ? category : best);
  const change = month[key] - before[key];
  const reason = Math.sign(change) === Math.sign(delta)
    ? ` · ${label.toLowerCase()} ${change > 0 ? '+' : '−'}${fmtMoney(Math.abs(change))}` : '';
  return `<p class="chart-note">${delta > 0 ? '+' : '−'}${fmtMoney(Math.abs(delta))} к прошлому месяцу${reason}</p>`;
}

function row(label, amount) {
  return `<div class="chart-detail-row"><span>${label}</span><strong>${fmtMoney(amount)}</strong></div>`;
}

function detailsHTML(months, first, last) {
  const month = months.get(selected);
  if (!month) {
    const message = first == null ? 'Нет периодов для графика.'
      : selected < first ? 'В этом месяце учёт ещё не начался.'
        : selected > last ? 'Этот месяц за пределами прогноза.' : 'Нет данных за этот месяц.';
    return `<div class="chart-details-empty"><h3>${title(selected)}</h3><p class="chart-note">${message}</p></div>`;
  }
  return `<div class="chart-details">
    <section>
      <h3>${title(selected)}${selected > current ? ' <small>План</small>' : selected === current ? ' <small>Текущий месяц</small>' : ''}</h3>
      <strong class="chart-total">${fmtMoney(month.total)}</strong>
      <p class="chart-note">${month.total ? 'Все платежи месяца' : 'Платежей нет'}${month.periods === 1 ? ' · учтён один период' : ''}</p>
      ${differenceHTML(month, months.get(selected - 1))}
      <div class="chart-breakdown">${categories.map(([key, label, cls]) =>
        row(`<span class="pay-type ${cls}">${icon(cls)}</span> ${label}`, month[key])).join('')}</div>
    </section>
    <section>
      ${row('Оплачено по отметкам', month.paid)}
      ${row('Осталось оплатить', month.total - month.paid)}
      ${month.expected || month.received ? `<div class="chart-returns">
        ${month.expected ? row('Мне должны · ожидается', month.expected) : ''}
        ${month.received ? row('Возвраты · получено', month.received) : ''}
        ${row('Расходы за вычетом возвратов', month.total - month.expected - month.received)}
      </div>` : ''}
      <button type="button" class="btn primary chart-open">Открыть платежи месяца</button>
    </section>
  </div>`;
}

function openPayments() {
  const [year, month] = monthParts(selected);
  S.view.y = year;
  S.view.m = month;
  S.view.tab = 'periods';
  render();
  const prefix = `${year}-${String(month).padStart(2, '0')}`;
  if (document.querySelector('#periods[data-scope="year"]')) {
    setTimeout(() => {
      if (S.view.tab === 'periods' && S.view.y === year && S.view.m === month) {
        document.querySelector(`#periods [data-drop-period^="${prefix}"]`)?.scrollIntoView({ block: 'start' });
      }
    }, 0);
  } else {
    window.scrollTo(0, 0);
  }
}

export function renderChart() {
  const root = document.getElementById('view-chart');
  if (!root) return;
  const months = chartMonths(S.timeline);
  const indices = [...months.keys()];
  const first = indices[0];
  const last = indices.at(-1);
  if (selected == null) {
    const calendarMonth = monthIndex(S.view.y, S.view.m);
    selected = months.has(calendarMonth) ? calendarMonth : current;
    start = centerOnSelection();
  }
  if (first != null) {
    // В окне должны остаться данные хотя бы одного месяца, в том числе после импорта.
    start = Math.max(first - count + 1, Math.min(last, start));
    if (selected < start) selected = first;
    else if (selected >= start + count) selected = last;
  }
  const windowMonths = Array.from({ length: count }, (_, i) => {
    const index = start + i;
    return { index, month: months.get(index) };
  });
  const max = chartTop(Math.max(0, ...windowMonths.map(point => point.month?.total ?? 0)));
  const end = start + count - 1;
  root.innerHTML = `<div class="card payment-chart">
    <header class="chart-head">
      <div><h2>Платежи по месяцам</h2><p class="chart-note">${title(start)} — ${title(end)}</p></div>
      <div class="chart-arrows">
        <button type="button" class="btn" data-chart-shift="-1" aria-label="Назад на ${count} мес."${first < start ? '' : ' disabled'}>${icon('chevronLeft')}</button>
        <button type="button" class="btn" data-chart-shift="1" aria-label="Вперёд на ${count} мес."${last > end ? '' : ' disabled'}>${icon('chevronRight')}</button>
      </div>
    </header>
    <div class="chart-ranges" role="group" aria-label="Диапазон графика">
      ${ranges.map(([length, label]) => `<button type="button" data-chart-range="${length}" aria-pressed="${count === length}">${label}<small>${length} мес.</small></button>`).join('')}
    </div>
    <p class="chart-save-error" role="alert" hidden>Не удалось сохранить данные на устройстве. График учитывает несохранённые изменения.</p>
    <div class="chart-key"><span>Платежи по календарю</span>${end > current ? '<span class="future">Будущие месяцы</span>' : ''}<span class="chart-unit">₽</span></div>
    ${plotHTML(windowMonths, max)}
    <p class="chart-note chart-caption">По месяцу платежа · — нет данных</p>
    <div class="chart-summary" aria-live="polite">${detailsHTML(months, first, last)}</div>
  </div>`;
  root.querySelectorAll('[data-chart-range]').forEach(button => button.onclick = () => {
    const nextCount = Number(button.dataset.chartRange);
    if (count === nextCount) return;
    count = nextCount;
    start = centerOnSelection();
    renderChart();
    root.querySelector(`[data-chart-range="${count}"]`).focus({ preventScroll: true });
  });
  root.querySelectorAll('[data-chart-month]').forEach(button => button.onclick = () => {
    selected = Number(button.dataset.chartMonth);
    renderChart();
    root.querySelector(`[data-chart-month="${selected}"]`).focus({ preventScroll: true });
  });
  root.querySelectorAll('[data-chart-shift]').forEach(button => button.onclick = () => {
    const direction = Number(button.dataset.chartShift);
    start += direction * count;
    const shifted = Math.max(first, Math.min(last, selected + direction * count));
    selected = Math.max(start, Math.min(start + count - 1, shifted));
    renderChart();
    const arrow = root.querySelector(`[data-chart-shift="${direction}"]:not(:disabled)`);
    (arrow || root.querySelector(`[data-chart-month="${selected}"]`))?.focus({ preventScroll: true });
  });
  root.querySelector('.chart-open')?.addEventListener('click', openPayments);
  const warning = root.querySelector('.chart-save-error');
  flushLocalChanges().catch(() => { warning.hidden = false; });
}
