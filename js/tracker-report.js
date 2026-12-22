import { parseCents, validDay } from './tracker.js';

// Дни заданы календарными ISO-датами. Смещение часового пояса здесь не участвует.
export function shiftDay(day, count) {
  return new Date(Date.parse(day) + count * 86400000).toISOString().slice(0, 10);
}

export function reportRange(mode, day, end = day, step = 0) {
  if (!validDay(day) || !validDay(end)) throw Error('Проверьте даты.');
  if (mode === 'custom' && end < day) throw Error('Конец периода раньше начала.');
  const d = new Date(day);
  if (mode === 'year' || mode === 'month') {
    const year = mode === 'year';
    d.setUTCDate(1);
    d.setUTCMonth(year ? step * 12 : d.getUTCMonth() + step);
    const start = d.toISOString().slice(0, 10);
    d.setUTCMonth(d.getUTCMonth() + (year ? 12 : 1), 0);
    return [start, d.toISOString().slice(0, 10)];
  }
  const week = mode === 'week';
  const size = week ? 7 : mode === 'custom' ? (Date.parse(end) - Date.parse(day)) / 86400000 + 1 : 1;
  const start = shiftDay(day, size * step - (week ? (d.getUTCDay() + 6) % 7 : 0));
  return [start, shiftDay(start, size - 1)];
}

export function report(entries, [from, to], income) {
  const rows = entries.filter(e => from <= e.date && e.date <= to && (e.cents > 0) === income);
  const sums = new Map();
  let total = 0;
  for (const e of rows) {
    const amount = Math.abs(e.cents);
    sums.set(e.category, (sums.get(e.category) || 0) + amount);
    total += amount;
  }
  return { rows, total, groups: [...sums].sort((a, b) => b[1] - a[1]) };
}

// Одна операция с округлением до копейки, без разбора произвольного кода.
export function calculate(a, op, b) {
  const left = BigInt(parseCents(a)), right = BigInt(parseCents(b));
  if (left < 0 || right < 0) throw Error('Введите неотрицательные числа.');
  if (op === '÷' && !right) throw Error('На ноль делить нельзя.');
  const result = op === '+' ? left + right : op === '−' ? left - right :
    op === '×' ? (left * right + 50n) / 100n : (left * 100n + right / 2n) / right;
  if (result <= 0 || result > 9999999999999n) throw Error('Проверьте сумму.');
  return Number(result);
}
