// Вкладка «Настройки»: экспорт/импорт (только шифрованный .nz — plaintext-JSON убран
// как небезопасный), keyfile, Sync ID, синхронизация, замок. Хендлеры мутируют
// S и зовут render(); включение/выключение синка и замка — через sync-ui.
// Зарплата, регулярные платежи и банки уехали во вкладку «Деньги» (views/money.js) —
// это данные, а не настройки приложения; здесь остался только «системный» слой.
// ВНИМАНИЕ БЕЗОПАСНОСТИ: логика ключей/сейфа перенесена ДОСЛОВНО — не менять при распиле.

import { S, adoptStateJSON, flushLocalChanges } from '../store.js';
import { render } from '../render.js';
import { $, esc, parseMoney, withBusy } from '../dom.js';
import { icon } from '../icons.js';
import { logEvent, getLogEntries, clearLog, exportLog } from '../diagnostics.js';
import { todayISO } from '../format.js';
import { generateKeyfile, parseKeyfileText, b64, encryptText, encryptTextWithKey, decryptToText, inspect } from '../crypto.js';
import { isConfigured as syncConfigured, generateSyncId, isValidSyncId, deriveChunkId, CHUNK_NAGRUZKA, AAD_MAIN } from '../sync.js';
import { createSyncEngine, updateSyncStatusUI, openLockSetup, openSyncConflict } from '../sync-ui.js';
import {
  exportState,
  clearVault, saveLegacy,
  getKeyfile, setKeyfile, clearKeyfile,
  getSyncId, setSyncId, clearSyncId,
  setSyncKey, clearSyncKey,
  getLock, setLock, clearLock,
} from '../db.js';

// <input type="file"> НЕ шлёт change, если выбран тот же самый файл, что и в прошлый раз.
// На успешном пути инпут пересоздаётся вызовом render(), а на неудачном (неверный пароль,
// чужой файл, отказ от замены) — оставался с прежним значением, и повторная попытка с ТЕМ ЖЕ
// файлом молча не срабатывала до перезагрузки страницы. Поэтому чистим value всегда.
let diagnosticsOpen = false;

function resetFileInput(input) {
  if (input) input.value = '';
}

async function myBackupFilename(sid) {
  const chunkId = await deriveChunkId(sid, CHUNK_NAGRUZKA);
  // Имя снимка должно совпадать с backup_id в SQL-экспорте архива.
  const bytes = new TextEncoder().encode('nagruzka-backup:' + chunkId);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const backupId = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  return `${backupId}.nz`;
}

export async function renderSettings() {
  const kf = await getKeyfile(S.db); // Uint8Array | undefined
  const sid = await getSyncId(S.db); // base64url-строка | undefined

  // Замок (Шаг 5): включается, когда есть мастер-ключ (S.vaultKey); использует тот же ключ.
  const lock = await getLock(S.db);
  const lockCard = (S.vaultKey || lock) ? `
    <section class="card">
      <h3>Замок · Face / Touch ID</h3>
      ${lock
        ? `<div class="keyfile-status">Включён${lock.bio ? ' · вход по Face/Touch ID' : ' · только пароль'}. При открытии приложение спрашивает ${lock.bio ? 'Face/Touch ID (или пароль).' : 'пароль.'}</div>
           <div class="form-actions" style="justify-content:flex-start;margin-top:10px">
             <button class="btn danger" id="lock-disable">Выключить замок</button>
           </div>`
        : `<div class="keyfile-status off">Выключен — данные шифруются, но открытие без пароля.</div>
           <div class="form-actions" style="justify-content:flex-start;margin-top:10px">
             <button class="btn primary" id="lock-enable" ${S.vaultKey ? '' : 'disabled'}>Включить замок (Face/Touch ID)</button>
           </div>
           ${S.vaultKey ? '<p class="hint">Один раз подтвердишь пароль → дальше вход по Face/Touch ID (пароль — запасной).</p>' : '<p class="hint">Сначала включи синхронизацию — замок использует тот же ключ.</p>'}`}
    </section>` : '';

  if (diagnosticsOpen) {
    const entries = getLogEntries().slice().reverse();
    const rows = entries.map(row => {
      const failed = /ERROR|FAILED|REJECTION|OFFLINE/.test(row.event);
      const detail = Object.entries(row.details || {}).map(([k, v]) => k + ': ' + esc(v)).join(' · ');
      return '<div class="diag-row"><span class="diag-dot ' + (failed ? 'bad' : 'ok') + '"></span>' +
        '<span class="diag-time">' + esc(new Date(row.time).toLocaleTimeString()) + '</span>' +
        '<div class="diag-main"><b>' + esc(row.event) + '</b>' + (detail ? '<small>' + detail + '</small>' : '') + '</div></div>';
    }).join('');
    $('#view-settings').innerHTML = '<div class="section-head"><button class="btn" id="diag-back">← Настройки</button><h2>Журнал диагностики</h2></div>' +
      '<section class="card"><p class="hint">Только технические события. Финансовые данные, пароли, ключи и Sync ID не записываются.</p>' +
      '<div class="form-actions" style="justify-content:flex-start"><button class="btn primary" id="diag-copy">' + icon('copy') + ' Копировать журнал</button>' +
      '<button class="btn danger" id="diag-clear">Очистить журнал</button></div>' +
      '<div class="diag-meta">' + entries.length + ' из 500 последних событий · ' + (navigator.onLine ? 'В сети' : 'Нет соединения') + '</div>' +
      '<div class="diag-list">' + (rows || '<p class="hint">Записей пока нет.</p>') + '</div></section>';
    $('#diag-back').onclick = () => { diagnosticsOpen = false; render(); };
    $('#diag-copy').onclick = async () => { const value = exportLog(); try { await navigator.clipboard.writeText(value); alert('Журнал скопирован ✓'); } catch { prompt('Скопируй журнал:', value); } };
    $('#diag-clear').onclick = () => { if (!confirm('Очистить локальный журнал диагностики?')) return; clearLog(); logEvent('LOG_CLEARED'); render(); };
    return;
  }
  // Ключ данных = Argon2id(пароль ⊕ keyfile ЭТОГО устройства). Пока данные зашифрованы
  // (сейф или замок), подмена keyfile молча ломает следующий ввод пароля: ключ выйдет
  // другим и сейф не откроется. Поэтому менять keyfile можно только без ключа;
  // скачать и скопировать — всегда.
  const kfBound = !!(S.vaultKey || lock);
  const kfLock = kfBound ? 'disabled' : '';

  $('#view-settings').innerHTML = `
    <div class="section-head"><h2>Настройки</h2><button class="btn small" id="mobile-history">История</button></div>

    <section class="card">
      <h3>Резервная копия · синхронизация</h3>
      <div class="keyfile-status ${kf ? 'on' : 'off'}">
        ${kf
          ? 'keyfile активен — второй фактор включён'
          : 'keyfile не задан — копия защищена только паролем'}
      </div>
      <div class="form-actions kf-actions" style="justify-content:flex-start;margin-top:8px">
        ${kf
          ? `<button class="btn" id="kf-download">${icon('download')} Скачать keyfile</button>
             <button class="btn" id="kf-copy">Скопировать текстом</button>
             <button class="btn danger" id="kf-clear" ${kfLock}>Удалить keyfile</button>`
          : `<button class="btn" id="kf-create" ${kfLock}>Создать keyfile</button>`}
        <button class="btn" id="kf-load" ${kfLock}>${icon('upload')} Загрузить keyfile</button>
        <button class="btn" id="kf-paste" ${kfLock}>Вставить текстом</button>
        <input type="file" id="kf-file" hidden>
      </div>
      ${kfBound ? `<p class="hint">keyfile на этом устройстве не меняется, пока данные зашифрованы: ключ выведен ${kf ? 'из пароля и этого keyfile' : 'только из пароля, без keyfile'}.</p>` : ''}
      <div class="form-actions" style="justify-content:flex-start;margin-top:10px">
        <button class="btn primary" id="enc-export-btn">${icon('lock')} Зашифровать и сохранить</button>
        <button class="btn" id="enc-import-btn">${icon('unlock')} Загрузить зашифрованную</button>
        <input type="file" id="enc-import-file" hidden>
      </div>
      <p class="hint">Один пароль на всё: файл открывается тем же паролем, что синхронизация (+ keyfile). Отдельный пароль для файла задавать не нужно.</p>
    </section>

    ${syncConfigured() ? `
    <section class="card">
      <h3>Синхронизация · realtime</h3>
      <div id="sync-status" class="keyfile-status"></div>
      <button class="btn primary" id="sync-conflict" hidden style="margin-top:8px">Выбрать копию данных</button>

      <div class="lbl-like" style="margin-top:12px">Sync ID — должен СОВПАДАТЬ на обоих устройствах</div>
      ${sid
        ? `<input id="sid-show" class="num" readonly value="${esc(sid)}"
             style="width:100%;font-family:ui-monospace,monospace;font-size:12px;letter-spacing:.3px">`
        : `<div class="keyfile-status off">не задан — нужен для связи устройств</div>`}
      <div class="form-actions" style="justify-content:flex-start;margin-top:8px">
        ${sid
          ? `<button class="btn" id="sid-copy">📋 Скопировать</button>
             <button class="btn danger" id="sid-clear">Удалить</button>`
          : `<button class="btn" id="sid-create">Создать Sync ID</button>`}
        <button class="btn" id="sid-paste">Вставить Sync ID</button>
      </div>
      ${sid && isValidSyncId(sid) ? `
        <div class="form-actions" style="justify-content:flex-start;margin-top:8px">
          <button class="btn" id="backup-copy" disabled>${icon('copy')} Скопировать имя бэкапа</button>
        </div>
        <p class="hint">Файл можно найти в архиве после первого бэкапа этого набора. Если доступ к архиву есть только у владельца, передай ему имя файла.</p>` : ''}

      <div class="form-actions" style="justify-content:flex-start;margin-top:10px">
        ${S.syncEngine?.enabled
          ? `<button class="btn" id="sync-off">Выключить синхронизацию</button>
             <button class="btn" id="sync-pass">Сменить пароль</button>`
          : `<button class="btn primary" id="sync-on" ${!sid ? 'disabled' : ''}>${icon('reg')} Включить синхронизацию</button>`}
      </div>
      ${(!sid || !kf) ? `<p class="hint">
        ${!sid ? 'Создай Sync ID на одном устройстве, «Скопировать» → на втором «Вставить» тот же. ' : ''}
        ${!kf ? 'Без keyfile данные защищает только пароль — нужна длинная фраза из 5–6 случайных слов. Если синк уже настроен на другом устройстве с keyfile, сначала загрузи его сюда.' : ''}
      </p>` : ''}
    </section>` : ''}
    ${lockCard}
    <section class="card diag-entry"><button class="diag-open" id="diag-open">${icon('fileText')}<span><b>Журнал диагностики</b><small>Технические события и ошибки приложения</small></span>${icon('chevronRight')}</button></section>
    <p class="hint diag-version">Версия приложения: ${esc(document.querySelector('#app-version')?.textContent || '—')}</p>`;

  $('#mobile-history').onclick = () => $('.tab[data-tab="history"]').click();
  if ($('#diag-open')) $('#diag-open').onclick = () => { diagnosticsOpen = true; logEvent('DIAGNOSTICS_OPENED'); render(); };

  // Замок (Шаг 5): включение через модалку (пароль в окне + Face ID по отдельной кнопке —
  // иначе iOS Safari бросает «document is not focused» на create() после нативного prompt).
  if ($('#lock-enable')) $('#lock-enable').onclick = () => openLockSetup();
  if ($('#lock-disable')) $('#lock-disable').onclick = async () => {
    if (!confirm('Выключить замок? Открытие перестанет спрашивать Face/Touch ID/пароль (данные останутся зашифрованы).')) return;
    await clearLock(S.db);
    if (S.vaultKey && S.vaultSalt) await setSyncKey(S.db, { key: S.vaultKey, salt: S.vaultSalt }); // вернуть «запомнить на устройстве»
    alert('Замок выключен.');
    render();
  };

  // --- keyfile (второй фактор) ---
  const downloadBytes = (bytes, name, type = 'application/octet-stream') => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([bytes], { type }));
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  if ($('#kf-create')) $('#kf-create').onclick = async () => {
    const bytes = generateKeyfile();
    await setKeyfile(S.db, bytes);
    S.currentKeyfile = bytes;
    downloadBytes(bytes, 'nagruzka.key');
    alert('keyfile создан и скачан.\n\nПерекиньте nagruzka.key на второе устройство (AirDrop) и там нажмите «Загрузить keyfile». Этот файл — НЕ для отправки вместе с зашифрованной копией.');
    render();
  };
  if ($('#kf-download')) $('#kf-download').onclick = () => downloadBytes(kf, 'nagruzka.key');
  // keyfile текстом — 44 символа для заметки в менеджере паролей. Тот же формат, что
  // даёт `base64 -i nagruzka.key` в терминале, так что старые заметки тоже подходят.
  if ($('#kf-copy')) $('#kf-copy').onclick = async () => {
    const text = b64.enc(kf);
    try {
      await navigator.clipboard.writeText(text);
      alert('keyfile скопирован текстом ✓\n\nВставь его в менеджер паролей рядом с паролем. На новом устройстве — «Вставить текстом».');
    } catch {
      prompt('Скопируй keyfile (выдели и скопируй):', text);   // поле prompt можно выделить
    }
  };
  if ($('#kf-paste')) $('#kf-paste').onclick = async () => {
    const txt = prompt('Вставь keyfile текстом (44 символа из менеджера паролей):');
    if (!txt) return;
    const bytes = parseKeyfileText(txt);
    if (!bytes) { alert('Это не похоже на keyfile «Нагрузки»: ожидается 44 символа base64.'); return; }
    await setKeyfile(S.db, bytes);
    S.currentKeyfile = bytes;
    alert('keyfile загружен ✓');
    render();
  };
  if ($('#kf-clear')) $('#kf-clear').onclick = async () => {
    if (!confirm('Удалить keyfile с этого устройства? Зашифрованные с ним копии перестанут открываться здесь, пока не загрузите keyfile снова.')) return;
    await clearKeyfile(S.db);
    S.currentKeyfile = null;
    render();
  };
  $('#kf-load').onclick = () => $('#kf-file').click();
  $('#kf-file').addEventListener('change', async e => {
    const input = e.target;
    try {
      const file = input.files[0];
      if (!file) return;
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (bytes.length !== 32) {
        alert('Это не похоже на keyfile «Нагрузки» (ожидается 32 байта).');
        return;
      }
      await setKeyfile(S.db, bytes);
      S.currentKeyfile = bytes;
      alert('keyfile загружен ✓');
      render();
    } finally {
      resetFileInput(input);
    }
  });

  // --- зашифрованная копия ---
  $('#enc-export-btn').onclick = async () => {
    try {
      let bytes;
      if (S.syncEngine?.key && S.syncEngine?.salt) {
        // один пароль: файл шифруется ключом синхронизации (с keyfile, если он задан),
        // открывается тем же паролем приложения — отдельный пароль для файла не нужен.
        bytes = await encryptTextWithKey(exportState(S.state), S.syncEngine.key, S.syncEngine.salt, !!kf);
      } else {
        // синхронизация не настроена — задаём пароль для файла вручную
        const pass = prompt('Пароль для шифрования (запиши — без него файл не открыть):');
        if (!pass) return;
        const again = prompt('Повтори пароль:');
        if (pass !== again) { alert('Пароли не совпали.'); return; }
        bytes = await encryptText(exportState(S.state), pass, kf);
      }
      downloadBytes(bytes, `nagruzka-${todayISO()}.nz`);
      alert('Зашифрованная копия сохранена ✓' + (kf ? '\n(с keyfile)' : '\n(без keyfile — только пароль)'));
    } catch (err) {
      alert('Не получилось: ' + err.message);
    }
  };

  $('#enc-import-btn').onclick = () => $('#enc-import-file').click();
  $('#enc-import-file').addEventListener('change', async e => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const meta = inspect(bytes); // проверка сигнатуры + нужен ли keyfile
      const pass = prompt('Пароль от копии (обычно — пароль синхронизации):');
      if (!pass) return;
      // Пометка «с keyfile» в файле — не гарантия: бэкап из GitHub ставит её всегда, даже
      // если синк настроен без keyfile. Поэтому без keyfile на устройстве пробуем паролем,
      // а с keyfile — сначала с ним, потом без.
      // ponytail: каждая попытка заново считает Argon2 (~1 с); неверный пароль при keyfile
      // на устройстве = до 6 попыток. Ускорять (один вывод ключа на вариант) — если начнёт мешать.
      const kfVariants = meta.needsKeyfile && kf ? [kf, null] : [null];
      // Три формата файла, пробуем по очереди: свежий бэкап чанка (AAD = метка),
      // старый бэкап (AAD = id чанка, требует Sync ID на устройстве) и ручной
      // экспорт (без AAD). Неверный пароль провалит все три → корректная ошибка.
      const oldAad = sid ? await deriveChunkId(sid, CHUNK_NAGRUZKA) : null;
      const variants = [AAD_MAIN, oldAad, undefined].filter((v, i) => i !== 1 || v);
      let json = null, lastErr = null;
      outer: for (const useKf of kfVariants) {
        for (const aad of variants) {
          try { json = await decryptToText(bytes, pass, useKf, aad); break outer; }
          catch (err) { lastErr = err; }
        }
      }
      if (json === null) {
        // Без Sync ID старый бэкап не открыть в принципе — а сообщение про пароль
        // отправляет человека перебирать пароли. Говорим, чего именно не хватает.
        if (meta.needsKeyfile && !kf) {
          throw new Error('Не удалось расшифровать паролем. Если копия сделана с keyfile — загрузите keyfile (файлом или текстом) и повторите.');
        }
        throw new Error(sid ? lastErr.message
          : 'Не удалось расшифровать. Если это бэкап из синхронизации, сделанный до 1.8.3, '
            + 'он привязан к Sync ID — вставьте Sync ID в настройках синхронизации и повторите. '
            + 'Иначе проверьте пароль и keyfile.');
      }
      // что внутри — показываем перед заменой
      const data = JSON.parse(json);
      const when = (data.exportedAt || '').slice(0, 10);
      const ok = confirm(
        `Расшифровано ✓\nДата копии: ${when || '—'}\n` +
        `Записей: ${data.records?.length ?? 0}, рассрочек: ${data.installments?.length ?? 0}\n\n` +
        'Импорт ЗАМЕНИТ все текущие данные. Продолжить?'
      );
      if (!ok) return;
      await adoptStateJSON(json);
      render();
      alert('Импорт выполнен ✓');
    } catch (err) {
      alert(err.message);
    } finally {
      resetFileInput(e.target);
    }
  });

  // --- синхронизация (этап 4b) ---
  if (syncConfigured()) {
    updateSyncStatusUI();
    if (!S.syncEngine) S.syncEngine = createSyncEngine();
    $('#sync-conflict').onclick = openSyncConflict;

    if ($('#sid-create')) $('#sid-create').onclick = async () => {
      const id = generateSyncId();
      await setSyncId(S.db, id);
      alert('Sync ID создан.\n\nНа этом устройстве нажми «Скопировать», на втором — «Вставить». Через Universal Clipboard скопированное на Маке вставляется прямо на айфоне.');
      render();
    };
    if ($('#sid-copy')) $('#sid-copy').onclick = async () => {
      try { await navigator.clipboard.writeText(sid); alert('Sync ID скопирован ✓'); }
      catch { const i = $('#sid-show'); i.focus(); i.select(); document.execCommand('copy'); alert('Sync ID выделен — Cmd/долгий тап → Копировать'); }
    };
    const backupCopy = $('#backup-copy');
    if (backupCopy) {
      // Имя готово до клика, чтобы Safari разрешил запись в буфер обмена.
      myBackupFilename(sid).then(filename => {
        backupCopy.onclick = async () => {
          try {
            await navigator.clipboard.writeText(filename);
            alert('Имя файла бэкапа скопировано ✓');
          } catch {
            prompt('Скопируй имя файла бэкапа:', filename);
          }
        };
        backupCopy.disabled = false;
      }).catch(() => { backupCopy.textContent = 'Имя бэкапа недоступно'; });
    }
    if ($('#sid-paste')) $('#sid-paste').onclick = async () => {
      const txt = (prompt('Вставь Sync ID со второго устройства:') || '').trim();
      if (!txt) return;
      if (!isValidSyncId(txt)) { alert('Это не похоже на Sync ID «Нагрузки».'); return; }
      await S.syncEngine.stop();
      await flushLocalChanges();
      // смена Sync ID = другая ячейка: возвращаем данные в плейнтекст, сбрасываем ключ/сейф
      if (S.vaultKey) { await saveLegacy(S.db, S.state); await clearVault(S.db); S.vaultKey = null; }
      if (S.syncEngine) S.syncEngine.key = null;
      S.syncStatus = 'off';
      await clearSyncKey(S.db);
      await setSyncId(S.db, txt);
      alert('Sync ID сохранён ✓ Теперь включи синхронизацию.');
      render();
    };
    if ($('#sid-clear')) $('#sid-clear').onclick = async () => {
      if (!confirm('Удалить Sync ID с этого устройства? Синхронизация здесь отключится.')) return;
      await S.syncEngine.stop();
      await flushLocalChanges();
      if (S.vaultKey) { await saveLegacy(S.db, S.state); await clearVault(S.db); S.vaultKey = null; } // вернуть в плейнтекст
      if (S.syncEngine) S.syncEngine.key = null;
      S.syncStatus = 'off';
      await clearSyncId(S.db);
      await clearSyncKey(S.db);
      render();
    };

    if ($('#sync-on')) $('#sync-on').onclick = async (e) => {
      const btn = e.currentTarget;
      if (!kf && !confirm('Включить синхронизацию без keyfile?\n\n'
        + 'Тогда копии на сервере и в бэкапе защищает только пароль: короткий можно подобрать по утёкшей копии. '
        + 'Используй длинную фразу из 5–6 случайных слов.\n\n'
        + 'Если синк уже настроен на другом устройстве с keyfile — нажми «Отмена» и сначала загрузи keyfile.')) return;
      const pass = prompt('Пароль синхронизации (запомнится на этом устройстве; сам пароль не хранится):');
      if (!pass) return;
      try {
        S.syncStatus = 'syncing'; updateSyncStatusUI();
        await withBusy(btn, () => S.syncEngine.unlock(sid, pass));   // Argon2 (~1с) + первая сверка с сервером
        await S.syncEngine.start();
        await S.syncEngine.pullAndApply();
        render();
      } catch (err) {
        await S.syncEngine.stop();
        S.syncStatus = 'off';
        alert(err.message || 'Не удалось включить синхронизацию');
        render();
      }
    };
    if ($('#sync-off')) $('#sync-off').onclick = async () => {
      try { await S.syncEngine.stop(); }
      catch { alert('Обмен остановлен, но настройку не удалось сохранить. Повтори выключение перед перезапуском.'); }
      render();
    };
    if ($('#sync-pass')) $('#sync-pass').onclick = async () => {
      const p1 = prompt('Новый пароль синхронизации (надёжный — запиши в менеджер паролей):');
      if (!p1) return;
      if (p1.length < 6) { alert('Слишком короткий — минимум 6 символов.'); return; }
      const p2 = prompt('Повтори новый пароль:');
      if (p1 !== p2) { alert('Пароли не совпали.'); return; }
      try {
        const lock = await getLock(S.db);
        if (!await S.syncEngine.changePassword(p1)) throw new Error('Синхронизация выключена');
        // При активном замке кэш-ключ НЕ восстанавливаем (иначе K снова лежит в готовом
        // виде и гейт обесценен), а биометрия заворачивает СТАРЫЙ ключ → сбрасываем её,
        // иначе на старте она развернёт ключ, которым сейф уже не открыть.
        if (lock) {
          const hadBio = !!lock.bio;
          alert('Пароль синхронизации изменён ✓\n\nЗамок теперь открывается НОВЫМ паролем.'
            + (hadBio ? '\nFace/Touch ID сброшен (он был привязан к старому паролю) — включи заново: Настройки → «Выключить замок» → «Включить замок».' : '')
            + '\n\nНа ДРУГИХ устройствах синк покажет «не удалось расшифровать» — там нажми «Выключить» и снова «Включить» уже с новым паролем.');
        } else {
          alert('Пароль синхронизации изменён ✓\n\nНа ДРУГИХ устройствах синк покажет «не удалось расшифровать» — там нажми «Выключить» и снова «Включить» уже с новым паролем.');
        }
        render();
      } catch (err) {
        alert(err.message);
      }
    };
  }
}

