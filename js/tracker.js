// Все суммы трекера — целые копейки, расход со знаком минус.
export function newTracker(start, opening = 0) {
  return {
    start, opening, entries: [],
    expenses: ['Продукты', 'Кафе', 'Транспорт', 'Дом', 'Связь', 'Здоровье', 'Без категории'],
    incomes: ['Зарплата', 'Другой доход', 'Без категории'],
  };
}

export function parseCents(text) {
  const value = text.replace(/\s/g, '').replace(',', '.').replace('−', '-');
  if (!/^-?\d{1,11}(\.\d{1,2})?$/.test(value)) throw Error('Укажите сумму в рублях с точностью до копейки.');
  return Math.round(Number(value) * 100);
}

export function validDay(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const ms = Date.parse(day);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === day;
}

export function balance(tracker) {
  return tracker.entries.reduce((total, entry) =>
    entry.date >= tracker.start ? total + entry.cents : total, tracker.opening);
}

export function validateTracker(state) {
  const t = state.settings.tracker;
  function check(ok) {
    if (!ok) throw Error('Некорректные данные трекера. Изменения не сохранены.');
  }
  if (t === undefined) {
    check(!state.records.some(r => r.trackerId));
    return;
  }
  check(t && validDay(t.start) && Number.isSafeInteger(t.opening) && Array.isArray(t.entries));
  const categories = [t.expenses, t.incomes].map(names => {
    check(Array.isArray(names) && names.length && names.length <= 500 &&
      names.every(n => typeof n === 'string' && n.trim() && n.length <= 100));
    check(new Set(names).size === names.length);
    return new Set(names);
  });
  const byId = new Map();
  let volume = Math.abs(t.opening);
  for (const e of t.entries) {
    check(e && typeof e.id === 'string' && e.id && !byId.has(e.id) && validDay(e.date));
    check(Number.isSafeInteger(e.cents) && e.cents && categories[Number(e.cents > 0)].has(e.category));
    check(e.note === undefined || (typeof e.note === 'string' && e.note.length <= 4096));
    volume += Math.abs(e.cents);
    byId.set(e.id, e);
  }
  check(Number.isSafeInteger(volume));
  for (const r of state.records) {
    if (!r.trackerId) continue;
    const entry = byId.get(r.trackerId);
    check(entry && r.paid && r.kind === 'expense' && entry.cents < 0 &&
      -entry.cents === Math.round(r.amount * 100));
    byId.delete(r.trackerId);
  }
}

export function matches(state, cents, category, date) {
  const used = new Set(state.records.map(r => r.trackerId));
  return state.settings.tracker.entries.filter(e => !used.has(e.id) &&
    e.cents === -cents && e.category === category &&
    Math.abs(Date.parse(e.date) - Date.parse(date)) <= 3 * 86400000);
}

export function linkExpense(state, record, date, category, existingId) {
  const t = state.settings.tracker;
  const cents = Math.round(record.amount * 100);
  if (existingId) {
    if (!matches(state, cents, category, date).some(e => e.id === existingId))
      throw Error('Операция уже занята или изменилась.');
    record.trackerId = existingId;
  } else {
    if (date < t.start || !validDay(date)) throw Error('Проверьте дату начала учёта.');
    record.trackerId = 'pay:' + record.id;
    t.entries.push({ id: record.trackerId, date, category, cents: -cents });
  }
  const source = record.regularId ? state.regulars.find(r => r.id === record.regularId)
    : state.installments.find(i => i.id === record.installmentId);
  if (source) source.trackerCategory = category;
  record.trackerCategory = category;
}

export function unlinkExpense(state, record) {
  if (record.trackerId === 'pay:' + record.id) {
    const t = state.settings.tracker;
    t.entries = t.entries.filter(e => e.id !== record.trackerId);
  }
  delete record.trackerId;
}

// Перенос в уже начатый учёт ограничен историей до старта.
// Стартовый остаток включает эту историю, пересчитывать его второй раз нельзя.
export function prepareImport(current, data, today) {
  const fresh = !current || (!current.entries.length && !current.imported);
  const t = current ? structuredClone(current) : newTracker(today);
  const ids = new Set(t.entries.map(e => e.id));
  const added = data.entries.filter(e => !ids.has(e.id) && (fresh || e.date < t.start));
  if (fresh) {
    t.start = added.reduce((first, e) => e.date < first ? e.date : first, today);
    t.opening = data.balance - added.reduce((n, e) => n + e.cents, 0);
  }
  for (const key of ['expenses', 'incomes']) {
    t[key] = [...new Set([...data[key], ...t[key]])];
  }
  for (const e of added) {
    const names = e.cents > 0 ? t.incomes : t.expenses;
    if (e.category === 'Без категории' && !names.includes(e.category)) names.push(e.category);
  }
  t.entries.push(...added);
  t.imported = true;
  validateTracker({ settings: { tracker: t }, records: [] });
  return { tracker: t, added: added.length, skipped: data.entries.length - added.length, fresh };
}
