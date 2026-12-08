// Месяц как целое число: сдвиг на шесть месяцев не зависит от длины месяца и TZ.
export const monthIndex = (year, month) => year * 12 + month - 1;
export const monthParts = index => [Math.floor(index / 12), index % 12 + 1];

export function chartMonths(timeline) {
  const months = new Map();
  for (const { period, payments } of timeline.values()) {
    const index = monthIndex(Number(period.slice(0, 4)), Number(period.slice(5, 7)));
    if (!months.has(index)) {
      months.set(index, { total: 0, paid: 0, regular: 0, installment: 0, once: 0,
        expected: 0, received: 0, periods: 0 });
    }
    const month = months.get(index);
    month.periods++;
    for (const { amount, paid, regularId, installmentId } of payments) {
      if (amount < 0) month[paid ? 'received' : 'expected'] -= amount;
      if (!(amount > 0)) continue;
      month.total += amount;
      if (paid) month.paid += amount;
      month[regularId ? 'regular' : installmentId ? 'installment' : 'once'] += amount;
    }
  }
  return months;
}
