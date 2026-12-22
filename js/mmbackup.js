// «Финансы» v1, SQLite user_version 35. Файлы читаются в памяти в отдельном Worker.
const MAX_DB = 32 * 1024 * 1024;

function requireFormat(ok) {
  if (!ok) throw Error('Повреждённая или неподдерживаемая копия «Финансов».');
}

function crc32(bytes) {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let x = n;
    for (let j = 0; j < 8; j++) x = (x >>> 1) ^ ((x & 1) ? 0xedb88320 : 0);
    table[n] = x;
  }
  let crc = -1;
  for (const byte of bytes) crc = (crc >>> 8) ^ table[(crc ^ byte) & 255];
  return (crc ^ -1) >>> 0;
}

// В mmbackup перед ZIP идут восемь байтов, смещения отсчитываются после них.
// Только два файла, без шифрования, ZIP64, вложений и распаковки на диск.
export async function unpackBackup(file) {
  requireFormat(file.size <= MAX_DB && file.size >= 30);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const u16 = i => view.getUint16(i, true);
  const u32 = i => view.getUint32(i, true);
  const end = bytes.length - 22;
  requireFormat(bytes.subarray(0, 8).every(x => x === 8) && u32(end) === 0x06054b50 &&
    u16(end + 10) === 2 && u16(end + 20) === 0);
  const central = u32(end + 16) + 8;
  requireFormat(central + u32(end + 12) === end);
  let pos = central, db, meta;
  const decoder = new TextDecoder();
  for (let i = 0; i < 2; i++) {
    requireFormat(u32(pos) === 0x02014b50 && !(u16(pos + 8) & 1) && u16(pos + 10) === 8);
    const length = u16(pos + 28);
    const isDb = decoder.decode(bytes.subarray(pos + 46, pos + 46 + length)).endsWith('.db');
    const size = u32(pos + 24);
    const local = u32(pos + 42) + 8;
    requireFormat(size > 0 && size <= (isDb ? MAX_DB : 4096) && u32(local) === 0x04034b50);
    const start = local + 30 + u16(local + 26) + u16(local + 28);
    const stop = start + u32(pos + 20);
    requireFormat(stop <= central);
    const stream = new Blob([bytes.subarray(start, stop)]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    const reader = stream.getReader();
    const output = new Uint8Array(size);
    let offset = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      requireFormat(offset + value.length <= size);
      output.set(value, offset);
      offset += value.length;
    }
    requireFormat(offset === size && crc32(output) === u32(pos + 16));
    if (isDb) db = output;
    else meta = JSON.parse(decoder.decode(output));
    pos += 46 + length + u16(pos + 30) + u16(pos + 32);
  }
  requireFormat(pos === end && meta?.version === 1 && db && decoder.decode(db.subarray(0, 16)) === 'SQLite format 3\0');
  return db;
}

export function readDatabase(db) {
  db.run('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA temp_store=MEMORY;');
  const rows = sql => db.exec(sql)[0]?.values || [];
  requireFormat(rows('PRAGMA user_version')[0]?.[0] === 35 && rows('PRAGMA quick_check(1)')[0]?.[0] === 'ok');
  const accounts = rows('SELECT uid,currencyCode,isRemoved FROM account');
  const active = accounts.filter(a => a[2] === 0);
  requireFormat(active.length === 1 && active[0][1] === 'RUB');
  const accountId = active[0][0];
  const removed = new Set(accounts.filter(a => a[2] === 1).map(a => a[0]));
  const balance = rows('SELECT uid,value FROM account_balance').find(a => a[0] === accountId)?.[1];
  requireFormat(Number.isSafeInteger(balance));
  const data = { balance, entries: [], expenses: [], incomes: [], excluded: 0, uncategorized: 0,
    deleted: rows('SELECT count(*) FROM "transaction" WHERE isRemoved=1')[0][0],
    transfers: rows('SELECT count(*) FROM transfer WHERE isRemoved=0')[0][0] };
  const categories = new Map();
  for (const [id, title, type] of rows('SELECT uid,title,type FROM category WHERE isRemoved=0 ORDER BY position')) {
    requireFormat(typeof title === 'string' && title.trim() && ['Expense', 'Income'].includes(type));
    categories.set(id, { title: title.trim(), type });
    data[type === 'Income' ? 'incomes' : 'expenses'].push(title.trim());
  }
  const columns = rows('PRAGMA table_info(category)').map(r => r[1]);
  data.styles = [];
  if (columns.includes('color') && columns.includes('icon')) {
    for (const [id, color, symbol] of rows('SELECT uid,color,icon FROM category WHERE isRemoved=0')) {
      const cat = categories.get(id);
      if (!cat || !Number.isInteger(color)) continue;
      data.styles.push({ name: cat.title, kind: cat.type === 'Income' ? 'incomes' : 'expenses',
        color: '#' + (color & 0xffffff).toString(16).padStart(6, '0'),
        symbol: typeof symbol === 'string' && /^[a-z0-9_]{1,32}$/.test(symbol) ? symbol : 'other' });
    }
  }
  const tags = new Map();
  if (rows('PRAGMA table_info(tag)').length) {
    for (const [id, name] of rows(`SELECT l.entityUid,t.name FROM sync_link l JOIN tag t ON t.uid=l.otherUid
        WHERE l.entityType='Transaction' AND l.otherType='Tag' AND l.isRemoved=0 AND t.isRemoved=0`)) {
      requireFormat(typeof name === 'string' && name.trim() && name.length <= 20);
      if (!tags.has(id)) tags.set(id, new Set());
      tags.get(id).add(name);
    }
  }
  const links = new Map();
  for (const [uid, key, value] of rows(`SELECT entityUid,otherType,otherUid FROM sync_link
      WHERE entityType='Transaction' AND isRemoved=0 AND otherType IN ('Account','Category')`)) {
    if (!links.has(uid)) links.set(uid, new Map());
    requireFormat(!links.get(uid).has(key));
    links.get(uid).set(key, value);
  }
  for (const [id, date, type, amount, currency, comment] of rows(`SELECT uid,date,type,amountInAccountCurrency,
      accountCurrencyCode,comment FROM "transaction" WHERE isRemoved=0 ORDER BY date DESC,created DESC`)) {
    const account = links.get(id)?.get('Account');
    if (removed.has(account)) { data.excluded++; continue; }
    requireFormat(account === accountId && typeof id === 'string' && id.length > 0 && id.length <= 128 &&
      currency === 'RUB' && Number.isSafeInteger(amount) && amount > 0 && ['Income', 'Expense'].includes(type));
    const cat = categories.get(links.get(id).get('Category'));
    requireFormat(!cat || cat.type === type);
    if (!cat) data.uncategorized++;
    const entry = { id: 'mm:' + id, date, cents: type === 'Income' ? amount : -amount,
      category: cat?.title || 'Без категории' };
    if (tags.has(id)) entry.tags = [...tags.get(id)];
    if (comment) entry.note = comment;
    data.entries.push(entry);
  }
  return data;
}
