// Точка входа: старт приложения (замок/сейф/синк), навигация по периодам,
// масштаб, вкладки. Вся логика — в модулях: store (состояние), render
// (диспетчер), views/* (экраны), sync-ui (синк+замок), engine (расчёты).

import { SEED } from './seed.js';
import {
  initStore, loadState,
  saveVault, loadVault, hasVault, clearPlaintextStores,
  getKeyfile, getSyncId, getSyncKey, getLock, getSyncEnabled,
} from './db.js';
import { render } from './render.js';
import { renderPeriods, isYearView } from './views/periods.js';
import { wireRail } from './views/rail.js';
import { createSyncEngine, runLockGate } from './sync-ui.js';
import { isConfigured as syncConfigured } from './sync.js';
import { $, $$, wireMoneyInputs, closeModal } from './dom.js';
import { S } from './store.js';
import { logEvent } from './diagnostics.js';


// ───────────────────────── запуск ─────────────────────────

// Свёрнутое левое меню — класс на <html>, по нему же CSS выбирает --nav-w.
// Ставим до первой отрисовки; экран закрыт стартовым лоадером, так что мигания нет.
if (localStorage.getItem('navCollapsed')) document.documentElement.classList.add('nav-collapsed');

function shiftMonth(delta) {
  S.view.m += delta;
  if (S.view.m < 1) { S.view.m = 12; S.view.y--; }
  if (S.view.m > 12) { S.view.m = 1; S.view.y++; }
  render();
}
// Стрелки шагают тем, что показано: в ленте года — годом, в месяце — месяцем.
function periodsNav(delta) {
  if (isYearView()) { S.view.y += delta; render(); }
  else shiftMonth(delta);
}


async function main() {
  logEvent('APP_STARTED');
  S.db = await initStore(SEED);
  S.currentKeyfile = await getKeyfile(S.db);
  const lock = await getLock(S.db);

  if (lock) {
    // ЗАМОК (Шаг 5): K открывается биометрией/паролём (overlay блокирует до успеха).
    S.vaultKey = await runLockGate(lock);
    S.vaultSalt = lock.salt;
  } else {
    // Путь 4b: свободно-используемый кэш-ключ «запомнить на устройстве».
    const saved = await getSyncKey(S.db);
    if (saved?.key) { S.vaultKey = saved.key; S.vaultSalt = saved.salt; }
  }

  // Загрузка состояния: есть ключ → зашифрованный сейф; иначе плейнтекст (или seed).
  if (S.vaultKey && await hasVault(S.db)) {
    S.state = await loadVault(S.db, S.vaultKey);
  } else {
    S.state = await loadState(S.db);
    if (S.vaultKey && !lock) {                    // 4b-миграция плейнтекст→сейф (вне замка-гейта)
      await saveVault(S.db, S.vaultKey, S.state);
      if (await loadVault(S.db, S.vaultKey)) await clearPlaintextStores(S.db); // чистим только после успешного чтения
    }
  }

  if (syncConfigured()) {
    S.syncEngine = createSyncEngine();
    const sid = await getSyncId(S.db);
    if (sid && S.vaultKey) {
      await S.syncEngine.prepare(sid);   // вычислить id чанка/меты из Sync ID
      S.syncEngine.key = S.vaultKey;
      S.syncEngine.salt = S.vaultSalt;
      if (await getSyncEnabled(S.db) !== false) {
        await S.syncEngine.start();
        S.syncEngine.pullAndApply();
      }
    }
  }
  $('#prev-month').addEventListener('click', () => periodsNav(-1));
  $('#next-month').addEventListener('click', () => periodsNav(1));
  // Рельс — индекс того, что показано: в месяце открывает месяц, в ленте года
  // прокручивает к нему (год-то уже на экране, менять там нечего).
  wireRail((y, m) => {
    if (isYearView() && y === S.view.y) {
      const mm = String(m).padStart(2, '0');
      // Задачей позже, а НЕ прямо в обработчике: браузер подтягивает прокрутку
      // к кнопке, получившей фокус от клика, уже после нас, и наш скролл молча
      // откатывался к нулю. setTimeout, а не requestAnimationFrame: rAF не
      // выполняется, когда вкладка не отрисовывается, — прокрутка бы просто
      // не случилась. Без smooth: до декабря идти тысячи пикселей.
      setTimeout(() => {
        document.querySelector(`#periods .card[data-drop-period^="${y}-${mm}"]`)
          ?.scrollIntoView({ block: 'start' });
      }, 0);
      return;
    }
    S.view.y = y; S.view.m = m; render();
  });

  // масштаб контента (только .view — топбар/таббар не трогаем). Хранится в localStorage.
  const clampZoom = z => Math.min(1.5, Math.max(0.6, Math.round(z * 10) / 10));
  function applyZoom(z) {
    z = clampZoom(z);
    S.zoomLevel = z;
    // контент и топбар масштабируем через zoom (они в потоке — безопасно). Таббар
    // фиксирован во всю ширину (left/right:0) — zoom ломает привязку, поэтому его
    // содержимое масштабируем переменной --ui-scale (см. .tabbar/.tab в CSS).
    // Единый коэффициент z → весь интерфейс живёт в одном масштабе, «ровно».
    $$('.view').forEach(v => { v.style.zoom = z; });
    const tb = $('.topbar'); if (tb) tb.style.zoom = z;
    document.documentElement.style.setProperty('--ui-scale', String(z));
    const el = $('#zoom-val'); if (el) el.textContent = Math.round(z * 100) + '%';
    localStorage.setItem('zoom', String(z));
    return z;
  }
  // Единица обзора зависит от масштаба и от того, широкий ли экран (isYearView).
  // Перерисовываем только на СМЕНЕ решения, а не на каждый пиксель ресайза;
  // force — когда перерисовать надо в любом случае (шаг зума внутри одного режима
  // тоже меняет вёрстку карточек).
  let wasYear;
  const syncScope = (force = false) => {
    const y = isYearView();
    const flipped = y !== wasYear;
    wasYear = y;
    if ((flipped || force) && S.view.tab === 'periods') renderPeriods();
  };
  const setZoom = z => { zoom = applyZoom(z); syncScope(true); };
  let zoom = applyZoom(parseFloat(localStorage.getItem('zoom')) || 1);
  wasYear = isYearView();                 // масштаб уже применён — решение достоверно
  window.addEventListener('resize', () => syncScope());
  $('#zoom-in').onclick = () => setZoom(zoom + 0.1);
  $('#zoom-out').onclick = () => setZoom(zoom - 0.1);
  // хоткеи Cmd/Ctrl +/−/0 ведём через НАШ масштаб (и глушим браузерный зум,
  // иначе два зума складываются и счётчик не совпадает)
  window.addEventListener('keydown', e => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
    if (e.key === '=' || e.key === '+')      { e.preventDefault(); setZoom(zoom + 0.1); }
    else if (e.key === '-' || e.key === '_') { e.preventDefault(); setZoom(zoom - 0.1); }
    else if (e.key === '0')                  { e.preventDefault(); setZoom(1); }
  });
  $$('.tab, .period-view-switch button').forEach(t => t.addEventListener('click', () => {
    if (S.view.tab === t.dataset.tab) return;
    S.view.tab = t.dataset.tab;
    render();
    if (S.view.tab === 'chart') window.scrollTo(0, 0);
  }));
  $('#modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });
  $('#modal-close').onclick = closeModal;

  // сворачивание левого меню (в режиме нижней панели кнопка скрыта CSS-ом)
  const navToggle = $('#nav-toggle');
  const labelNavToggle = () => {
    const collapsed = document.documentElement.classList.contains('nav-collapsed');
    const label = collapsed ? 'Развернуть меню' : 'Свернуть меню';
    navToggle.setAttribute('aria-expanded', String(!collapsed));
    navToggle.setAttribute('aria-label', label);
    navToggle.title = label;
  };
  labelNavToggle();                       // состояние могло прийти из localStorage
  navToggle.onclick = () => {
    const collapsed = document.documentElement.classList.toggle('nav-collapsed');
    localStorage.setItem('navCollapsed', collapsed ? '1' : '');
    labelNavToggle();
  };
  wireMoneyInputs(document);
  render();
  showVersion();
}

// Версия = имя активного кэша сервис-воркера (единственный источник — CACHE в sw.js),
// поэтому метка показывает то, что РЕАЛЬНО загружено. До установки SW кэша ещё нет —
// добираем повторно, когда воркер возьмёт управление.
async function showVersion() {
  const el = $('#app-version');
  if (!el || !('caches' in window)) return;
  try {
    const keys = await caches.keys();
    // версии из имён кэшей SW (nagruzka-МАЖОР.МИНОР.ТРИВИАЛ) → показываем наибольшую
    const vers = keys
      .map(k => (k.match(/nagruzka-(\d+\.\d+\.\d+)/) || [])[1])
      .filter(Boolean)
      .sort((a, b) => {
        const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
        return pa[0] - pb[0] || pa[1] - pb[1] || pa[2] - pb[2];
      });
    if (vers.length) el.textContent = 'v' + vers[vers.length - 1];
  } catch { /* caches недоступны — метка остаётся пустой */ }
}
if ('serviceWorker' in navigator) navigator.serviceWorker.ready.then(showVersion).catch(() => {});

window.addEventListener('error', e => logEvent('JS_ERROR', { errorName: e.error?.name || 'Error' }));
window.addEventListener('unhandledrejection', e => logEvent('UNHANDLED_REJECTION', { errorName: e.reason?.name || 'Rejection' }));
window.addEventListener('online', () => logEvent('NETWORK_ONLINE'));
window.addEventListener('offline', () => logEvent('NETWORK_OFFLINE'));

// прячем стартовый лоадер, когда приложение построено (или упало — не висеть вечно)
main().finally(() => document.getElementById('boot-loader')?.classList.add('is-hidden'));
