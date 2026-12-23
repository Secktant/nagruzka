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
  if (t.styles !== undefined) {
    check(Array.isArray(t.styles) && t.styles.length <= 1000);
    const seen = new Set();
    for (const s of t.styles) {
      // Клиент 1.14 мог переименовать категорию, не зная об оформлении.
      check(s && ['expenses', 'incomes'].includes(s.kind) &&
        typeof s.name === 'string' && s.name.trim() && s.name.length <= 100);
      check(typeof s.color === 'string' && /^#[0-9a-f]{6}$/i.test(s.color));
      check(typeof s.symbol === 'string' && /^[a-z0-9_]{1,32}$/.test(s.symbol));
      const key = s.kind + ':' + s.name;
      check(!seen.has(key));
      seen.add(key);
    }
  }
  const byId = new Map();
  let volume = Math.abs(t.opening);
  for (const e of t.entries) {
    check(e && typeof e.id === 'string' && e.id && !byId.has(e.id) && validDay(e.date));
    check(Number.isSafeInteger(e.cents) && e.cents && categories[Number(e.cents > 0)].has(e.category));
    check(e.note === undefined || (typeof e.note === 'string' && e.note.length <= 4096));
    if (e.tags !== undefined) check(Array.isArray(e.tags) && e.tags.length <= 100 &&
      e.tags.every(tag => typeof tag === 'string' && tag.trim() && tag.length <= 20) &&
      new Set(e.tags).size === e.tags.length);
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

// null означает удаление. Пустой массив сохраняет явное снятие последнего
// тега при повторном импорте. Записи без тегов оставляем без изменений.
export function changeTag(tracker, old, name) {
  if (name !== null) {
    name = name.trim();
    if (!name || name.length > 20) throw Error('Укажите название от 1 до 20 символов.');
    if (tracker.entries.some(e => e.tags?.includes(name))) throw Error('Такой тег уже есть.');
  }
  let count = 0;
  for (const entry of tracker.entries) {
    if (!entry.tags?.includes(old)) continue;
    entry.tags = name === null ? entry.tags.filter(tag => tag !== old)
      : entry.tags.map(tag => tag === old ? name : tag);
    count++;
  }
  return count;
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
  if (source && !source.trackerCategory) source.trackerCategory = category;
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
    const incoming = fresh ? data[key] : added.filter(e => (e.cents > 0) === (key === 'incomes')).map(e => e.category);
    t[key] = [...new Set(fresh ? [...incoming, ...t[key]] : [...t[key], ...incoming])];
  }
  for (const e of added) {
    const names = e.cents > 0 ? t.incomes : t.expenses;
    if (e.category === 'Без категории' && !names.includes(e.category)) names.push(e.category);
  }
  // Копия, уже перенесённая в 1.14, может дополнить оформление и теги.
  // При повторе не восстанавливаем удалённые пользователем теги и не меняем его цвета.
  let enriched = 0;
  const byId = new Map(t.entries.map(e => [e.id, e]));
  for (const e of data.entries) {
    const row = byId.get(e.id);
    if (row && row.tags === undefined && e.tags?.length && row.cents === e.cents && row.date === e.date) {
      row.tags = e.tags;
      enriched++;
    }
  }
  if (t.styles) t.styles = t.styles.filter(s => t[s.kind].includes(s.name));
  for (const style of data.styles || []) {
    if (!t[style.kind]?.includes(style.name)) continue;
    const styles = t.styles ||= [];
    if (!styles.some(s => s.kind === style.kind && s.name === style.name)) {
      styles.push(style);
      enriched++;
    }
  }
  t.entries.push(...added);
  t.imported = true;
  validateTracker({ settings: { tracker: t }, records: [] });
  return { tracker: t, enriched, added: added.length, skipped: data.entries.length - added.length, fresh };
}
