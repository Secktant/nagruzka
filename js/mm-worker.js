// sql.js 1.17.0 (MIT), локальные файлы из npm-пакета sql.js/dist.
importScripts('./vendor/sql-wasm.js');

self.onmessage = async ({ data: file }) => {
  try {
    const { unpackBackup, readDatabase } = await import('./mmbackup.js');
    const bytes = await unpackBackup(file);
    const SQL = await initSqlJs({ locateFile: name => './vendor/' + name });
    const db = new SQL.Database(bytes);
    try {
      self.postMessage({ data: readDatabase(db) });
    } finally {
      db.close();
    }
  } catch {
    self.postMessage({ error: true });
  }
};
