// Service worker «Нагрузки». Стратегия: network-first с откатом в кэш —
// онлайн всегда свежие файлы, офлайн работает из кэша.
// Версия по семантике МАЖОР.МИНОР.ТРИВИАЛ — поднимать при каждом деплое:
//   ТРИВИАЛ — багфиксы/мелочи, МИНОР — новые фичи, МАЖОР — крупные изменения.
// Это ЕДИНСТВЕННЫЙ источник версии (её же показывает метка в углу) и ключ
// инвалидации кэша: activate удаляет все кэши, кроме текущего CACHE.
const CACHE = 'nagruzka-1.16.0';
const ASSETS = [
  './',
  'index.html',
  'style.css',
  'manifest.webmanifest',
  'js/app.js',
  'js/diagnostics.js',
  'js/icons.js',
  'js/format.js',
  'js/dom.js',
  'js/store.js',
  'js/tracker.js',
  'js/tracker-report.js',
  'js/views/operation.js',
  'js/views/tracker.js',
  'js/mmbackup.js',
  'js/mm-worker.js',
  'js/vendor/sql-wasm.js',
  'js/vendor/sql-wasm.wasm',
  'js/render.js',
  'js/payment-chart.js',
  'js/chips.js',
  'js/sync-ui.js',
  'js/views/debts.js',
  'js/views/chart.js',
  'js/views/history.js',
  'js/views/money.js',
  'js/views/periods.js',
  'js/views/rail.js',
  'js/views/settings.js',
  'js/engine.js',
  'js/autoplan.js',
  'js/db.js',
  'js/seed.js',
  'js/crypto.js',
  'js/sync.js',
  'js/sync-config.js',
  'js/lock.js',
  'js/vendor/argon2.umd.min.js',
  'icons/favicon.svg',
  'icons/favicon-32.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/apple-touch-icon-180.png',
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE)
      .then(c => Promise.all(ASSETS.map(u =>
        fetch(u, { cache: 'reload' }).then(r => c.put(u, r)).catch(() => {}))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return; // чужие запросы не трогаем (их и нет)

  // cache: 'reload' — берём из сети в обход HTTP-кэша браузера (иначе отдаёт устаревшее),
  // офлайн — откат в кэш.
  e.respondWith(
    fetch(e.request, { cache: 'reload' })
      .then(resp => {
        const copy = resp.clone();
        caches.open(CACHE).then(c => c.put(e.request, copy)).catch(() => {});
        return resp;
      })
      .catch(() => caches.match(e.request).then(r => r || caches.match('index.html')))
  );
});
