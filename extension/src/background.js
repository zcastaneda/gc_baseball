/**
 * MV3 Background Event Page (Firefox 128+) / Service Worker
 *
 * Manages:
 *  - Local storage of captured GameChanger games (plays, pitches, box scores)
 *  - Private, least-privilege Google Sheets API v4 syncing via OAuth (`drive.file`)
 *  - Automated Schedule Batch Capture queue (steps through games sequentially in a background tab)
 */
'use strict';

if (typeof self.GCSheetsOAuth === 'undefined' && typeof importScripts === 'function') {
  importScripts('sheets-oauth.js');
}
if (typeof self.GCRunLogger === 'undefined' && typeof importScripts === 'function') {
  importScripts('run-logger.js');
}

const extApi = typeof browser !== 'undefined' ? browser : chrome;

const STORAGE_KEYS = {
  GAMES: 'gc_captured_games_v1',
  SETTINGS: 'gc_sync_settings_v2',
  RUN_LOGS: 'gc_run_logs_v1'
};

const MAX_STORED_RUN_LOGS = 10;

const DEFAULT_SETTINGS = {
  oauthClientId: '',
  spreadsheetId: '',
  spreadsheetUrl: '',
  spreadsheetTitle: '',
  autoSyncOnCapture: true,
  autoDownloadRunLog: true
};

// Live Schedule Batch Capture state
const batchState = {
  running: false,
  cancelRequested: false,
  total: 0,
  processed: 0,
  succeeded: 0,
  failed: 0,
  synced: 0,
  currentTitle: '',
  statusMessage: '',
  lastLogFilename: '',
  helperTabId: null
};

function getAppVersion() {
  try {
    return (extApi && extApi.runtime && typeof extApi.runtime.getManifest === 'function' && extApi.runtime.getManifest().version) || '';
  } catch (_) {
    return '';
  }
}

async function getStoredRunLogs() {
  const res = await extApi.storage.local.get(STORAGE_KEYS.RUN_LOGS);
  return Array.isArray(res[STORAGE_KEYS.RUN_LOGS]) ? res[STORAGE_KEYS.RUN_LOGS] : [];
}

async function downloadRunLogFile(logRecord) {
  if (!logRecord || !logRecord.content || !extApi || !extApi.downloads || !extApi.downloads.download) {
    return { ok: false, error: 'Downloads API unavailable.' };
  }
  try {
    let url = '';
    let shouldRevoke = false;
    if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      const blob = new Blob([logRecord.content], { type: 'text/plain;charset=utf-8' });
      url = URL.createObjectURL(blob);
      shouldRevoke = true;
    } else {
      url = `data:text/plain;charset=utf-8,${encodeURIComponent(logRecord.content)}`;
    }
    const opts = {
      url,
      filename: logRecord.filename,
      saveAs: false,
      conflictAction: 'uniquify'
    };
    const dl = extApi.downloads.download(opts);
    if (dl && typeof dl.then === 'function') {
      await dl;
    }
    if (shouldRevoke) {
      setTimeout(() => {
        try { URL.revokeObjectURL(url); } catch (_) {}
      }, 10000);
    }
    return { ok: true, filename: logRecord.filename };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
}

async function saveAndEmitRunLog(logRecord, settings) {
  if (!logRecord) return null;
  try {
    const existing = await getStoredRunLogs();
    const updated = [logRecord, ...existing].slice(0, MAX_STORED_RUN_LOGS);
    await extApi.storage.local.set({ [STORAGE_KEYS.RUN_LOGS]: updated });
  } catch (_) {}

  const cfg = settings || (await getSettings());
  if (cfg.autoDownloadRunLog !== false) {
    await downloadRunLogFile(logRecord);
  }
  return logRecord;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function getSettings() {
  const res = await extApi.storage.local.get(STORAGE_KEYS.SETTINGS);
  return { ...DEFAULT_SETTINGS, ...(res[STORAGE_KEYS.SETTINGS] || {}) };
}

async function saveSettings(next) {
  const merged = { ...(await getSettings()), ...next };
  await extApi.storage.local.set({ [STORAGE_KEYS.SETTINGS]: merged });
  return merged;
}

async function getStoredGames() {
  const res = await extApi.storage.local.get(STORAGE_KEYS.GAMES);
  return res[STORAGE_KEYS.GAMES] || {};
}

async function upsertStoredGame(bundle, syncStatus) {
  const all = await getStoredGames();
  const gameId = bundle.game.game_id;
  all[gameId] = {
    game: bundle.game,
    plateAppearances: bundle.plateAppearances || [],
    pitches: bundle.pitches || [],
    boxScoreStats: bundle.boxScoreStats || [],
    updatedAt: new Date().toISOString(),
    syncStatus: syncStatus || (all[gameId] && all[gameId].syncStatus) || 'local'
  };
  await extApi.storage.local.set({ [STORAGE_KEYS.GAMES]: all });
  return all[gameId];
}

async function deleteStoredGame(gameId) {
  const all = await getStoredGames();
  delete all[gameId];
  await extApi.storage.local.set({ [STORAGE_KEYS.GAMES]: all });
  return all;
}

async function ensureAuthToken(interactive) {
  const settings = await getSettings();
  const existing = await self.GCSheetsOAuth.getSessionToken();
  if (existing) return existing;
  if (!settings.oauthClientId) {
    throw new Error('Configure your personal Google OAuth Client ID in the Private Sync tab first.');
  }
  return self.GCSheetsOAuth.signIn(settings.oauthClientId, Boolean(interactive));
}

async function syncBundleToSheets(bundle, interactive = false) {
  const settings = await getSettings();
  if (!settings.oauthClientId) {
    return { ok: false, error: 'Google OAuth Client ID is not configured yet.' };
  }
  if (!settings.spreadsheetId) {
    return { ok: false, error: 'Create your dedicated GameChanger Google Sheet first in the Private Sync tab.' };
  }

  try {
    const token = await ensureAuthToken(interactive);
    const result = await self.GCSheetsOAuth.syncGameToSpreadsheet(token, settings.spreadsheetId, bundle);
    await upsertStoredGame(bundle, 'synced');
    return { ok: true, result };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
}

function sendMessageToTab(tabId, message) {
  if (typeof browser !== 'undefined') {
    return browser.tabs.sendMessage(tabId, message);
  }
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, message, (resp) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
      } else {
        resolve(resp);
      }
    });
  });
}

function waitForTabComplete(tabId, timeoutMs = 15000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      extApi.tabs.onUpdated.removeListener(listener);
      clearTimeout(timer);
      resolve();
    };
    const listener = (updatedId, info) => {
      if (updatedId === tabId && info.status === 'complete') {
        finish();
      }
    };
    extApi.tabs.onUpdated.addListener(listener);
    const timer = setTimeout(finish, timeoutMs);
  });
}

/**
 * Sequentially walk through a list of schedule games in a single inactive helper tab,
 * capturing Plays + Pitch Logs + Box Score Stats for each game and syncing to Sheets.
 */
async function runScheduleBatch(queue, batchMeta) {
  batchState.running = true;
  batchState.cancelRequested = false;
  batchState.total = queue.length;
  batchState.processed = 0;
  batchState.succeeded = 0;
  batchState.failed = 0;
  batchState.synced = 0;
  batchState.currentTitle = '';
  batchState.lastLogFilename = '';
  batchState.statusMessage = `Starting batch capture for ${queue.length} game(s)...`;

  const settings = await getSettings();
  const hasToken = Boolean(await self.GCSheetsOAuth.getSessionToken());
  const canAutoSync = Boolean(settings.autoSyncOnCapture && settings.spreadsheetId && hasToken);

  const runLog = self.GCRunLogger.createRunLog('batch-schedule', {
    version: getAppVersion(),
    spreadsheetId: settings.spreadsheetId,
    spreadsheetTitle: settings.spreadsheetTitle
  });
  const meta = batchMeta || {};
  runLog.log(
    'INFO',
    `Starting schedule batch capture: queued=${queue.length} (discovered=${meta.discoveredCount ?? queue.length}, filter=${meta.gameTypeFilter || 'all'}, skipCaptured=${Boolean(meta.skipCaptured)}, onlyCompleted=${Boolean(meta.onlyCompleted)}, autoSync=${canAutoSync})`
  );

  let helperTab = null;
  let totalPAs = 0;
  let totalPitches = 0;

  try {
    helperTab = await extApi.tabs.create({ url: queue[0].url, active: false });
    batchState.helperTabId = helperTab.id;

    for (let i = 0; i < queue.length; i++) {
      if (batchState.cancelRequested) {
        batchState.statusMessage = `Stopped after ${batchState.processed}/${batchState.total} games.`;
        runLog.log('WARN', `Batch stopped by user after ${batchState.processed}/${batchState.total} game(s).`);
        break;
      }

      const item = queue[i];
      batchState.currentTitle = item.title || item.gameId;
      batchState.statusMessage = `(${i + 1}/${queue.length}) Loading ${batchState.currentTitle}...`;
      runLog.log('INFO', `(${i + 1}/${queue.length}) Loading ${batchState.currentTitle} [${item.gameId || 'no-id'}]`);

      if (i > 0) {
        await extApi.tabs.update(helperTab.id, { url: item.url });
      }
      await waitForTabComplete(helperTab.id, 15000);
      await sleep(2200); // Allow GC React SPA to hydrate & fetch game JSON

      if (batchState.cancelRequested) break;

      batchState.statusMessage = `(${i + 1}/${queue.length}) Extracting Plays & Stats: ${batchState.currentTitle}...`;

      let captured = null;
      let lastErr = '';
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          captured = await sendMessageToTab(helperTab.id, { type: 'GC_CAPTURE_GAME_AUTOMATED' });
          if (captured && captured.ok && captured.data && captured.data.game) break;
        } catch (err) {
          lastErr = err && err.message ? err.message : String(err);
          if (attempt === 2) {
            batchState.statusMessage = `(${i + 1}/${queue.length}) Skipped ${batchState.currentTitle}: ${lastErr}`;
          }
        }
        if (attempt === 1 && !batchState.cancelRequested) {
          batchState.statusMessage = `(${i + 1}/${queue.length}) Retrying ${batchState.currentTitle}...`;
          runLog.log('WARN', `  Attempt 1 returned no game data for ${batchState.currentTitle}; retrying...`);
          await sleep(2500);
        }
      }

      if (captured && captured.ok && captured.data && captured.data.game) {
        if (item.gameId && !captured.data.game.game_id) {
          captured.data.game.game_id = item.gameId;
        }
        if (item.date && !captured.data.game.game_date) {
          captured.data.game.game_date = item.date;
        }
        const isScrim = Boolean(item.isScrimmage || captured.data.game.is_scrimmage);
        const gameType = isScrim ? 'scrimmage' : (item.gameType || captured.data.game.game_type || 'regular');
        const teamName = (captured.data.game.team_name && !/^(home|away)(?:\s+team)?$/i.test(captured.data.game.team_name))
          ? captured.data.game.team_name
          : (item.teamName || captured.data.game.team_name || '');
        const seasonYear = captured.data.game.season_year || item.seasonYear || (captured.data.game.game_date ? String(captured.data.game.game_date).slice(0, 4) : '');

        captured.data.game.is_scrimmage = isScrim;
        captured.data.game.game_type = gameType;
        captured.data.game.team_name = teamName;
        captured.data.game.season_year = seasonYear;

        for (const pa of captured.data.plateAppearances || []) {
          pa.team_name = pa.team_name || teamName;
          pa.season_year = pa.season_year || seasonYear;
        }
        for (const p of captured.data.pitches || []) {
          p.team_name = p.team_name || teamName;
          p.season_year = p.season_year || seasonYear;
        }
        if (Array.isArray(captured.data.boxScoreStats)) {
          for (const row of captured.data.boxScoreStats) {
            row.game_type = gameType;
            row.team_name = row.team_name || teamName;
            row.season_year = row.season_year || seasonYear;
          }
        }

        await upsertStoredGame(captured.data, 'local');
        batchState.succeeded += 1;

        const paCount = (captured.data.plateAppearances || []).length;
        const pitchCount = (captured.data.pitches || []).length;
        const boxCount = (captured.data.boxScoreStats || []).length;
        totalPAs += paCount;
        totalPitches += pitchCount;

        let syncStatus = 'Saved locally (auto-sync off or not signed in)';
        let syncError = '';
        if (canAutoSync) {
          batchState.statusMessage = `(${i + 1}/${queue.length}) Syncing ${batchState.currentTitle} to Google Sheets...`;
          const syncRes = await syncBundleToSheets(captured.data, false);
          if (syncRes.ok) {
            batchState.synced += 1;
            syncStatus = 'Synced to Google Sheets';
          } else {
            syncStatus = 'Sync failed';
            syncError = syncRes.error || 'Unknown error';
          }
        }

        runLog.logGameResult({
          game: captured.data.game,
          paCount,
          pitchCount,
          boxCount,
          endpoints: captured.capturedEndpoints || [],
          samplePitches: captured.data.pitches || [],
          syncStatus,
          syncError
        });
      } else {
        batchState.failed += 1;
        runLog.log('WARN', `  Failed to capture ${batchState.currentTitle}: ${lastErr || 'No plays or box score stats detected'}`);
      }

      batchState.processed += 1;

      if (i < queue.length - 1 && !batchState.cancelRequested) {
        await sleep(2000);
      }
    }

    if (!batchState.cancelRequested) {
      batchState.statusMessage = `Done! Captured ${batchState.succeeded}/${batchState.total} game(s)` +
        (batchState.failed ? ` (${batchState.failed} had no stats/plays)` : '') +
        (canAutoSync ? ` • ${batchState.synced} synced to Sheets.` : ' • saved locally.');
    }
  } catch (err) {
    const errMsg = err && err.message ? err.message : String(err);
    batchState.statusMessage = `Batch error: ${errMsg}`;
    runLog.log('ERROR', `Fatal batch error: ${errMsg}`);
  } finally {
    if (helperTab && helperTab.id) {
      try {
        await extApi.tabs.remove(helperTab.id);
      } catch (_) {}
    }
    const finalized = runLog.finalize({
      Status: batchState.cancelRequested ? 'Stopped' : 'Completed',
      Games_Processed: `${batchState.processed}/${batchState.total}`,
      Games_Captured: batchState.succeeded,
      Games_Failed: batchState.failed,
      Games_Synced: batchState.synced,
      Total_Plate_Appearances: totalPAs,
      Total_Pitches: totalPitches
    });
    await saveAndEmitRunLog(finalized, settings);
    batchState.lastLogFilename = finalized.filename;
    batchState.helperTabId = null;
    batchState.running = false;
  }
}

function getBatchSnapshot() {
  return {
    running: batchState.running,
    total: batchState.total,
    processed: batchState.processed,
    succeeded: batchState.succeeded,
    failed: batchState.failed,
    synced: batchState.synced,
    currentTitle: batchState.currentTitle,
    statusMessage: batchState.statusMessage,
    lastLogFilename: batchState.lastLogFilename
  };
}

async function handleMessage(message) {
  switch (message.type) {
    case 'GC_GET_STATE': {
      const [settings, gamesMap, token] = await Promise.all([
        getSettings(),
        getStoredGames(),
        self.GCSheetsOAuth.getSessionToken()
      ]);
      return {
        ok: true,
        settings,
        games: Object.values(gamesMap),
        signedIn: Boolean(token),
        redirectUri: self.GCSheetsOAuth.getRedirectUri(),
        batch: getBatchSnapshot()
      };
    }

    case 'GC_SAVE_SETTINGS': {
      const settings = await saveSettings(message.settings || {});
      return { ok: true, settings };
    }

    case 'GC_OAUTH_SIGN_IN': {
      const cid = (message.oauthClientId || (await getSettings()).oauthClientId || '').trim();
      await saveSettings({ oauthClientId: cid });
      await self.GCSheetsOAuth.signIn(cid, true);
      return { ok: true, signedIn: true };
    }

    case 'GC_OAUTH_SIGN_OUT': {
      await self.GCSheetsOAuth.signOut();
      return { ok: true, signedIn: false };
    }

    case 'GC_CREATE_SHEET': {
      const token = await ensureAuthToken(true);
      const title = (message.title || 'GameChanger Pitch & Play Log').trim();
      const created = await self.GCSheetsOAuth.createGameChangerSpreadsheet(token, title);
      const settings = await saveSettings({
        spreadsheetId: created.spreadsheetId,
        spreadsheetUrl: created.spreadsheetUrl,
        spreadsheetTitle: created.title || title
      });
      return { ok: true, created, settings };
    }

    case 'GC_TEST_CONNECTION': {
      const settings = await getSettings();
      if (!settings.spreadsheetId) {
        return { ok: false, error: 'No spreadsheet linked yet. Click "Create Dedicated Sheet" first.' };
      }
      const token = await ensureAuthToken(true);
      const data = await self.GCSheetsOAuth.readSpreadsheetData(token, settings.spreadsheetId);
      return {
        ok: true,
        spreadsheetName: data.spreadsheetName,
        spreadsheetUrl: data.spreadsheetUrl,
        gamesCount: data.games.length
      };
    }

    case 'GC_PULL_FROM_SHEETS': {
      const settings = await getSettings();
      if (!settings.spreadsheetId) {
        return { ok: false, error: 'No Google Sheet linked yet. Set up OAuth in the extension popup first.' };
      }
      const token = await ensureAuthToken(Boolean(message.interactive));
      const data = await self.GCSheetsOAuth.readSpreadsheetData(token, settings.spreadsheetId);
      return {
        ok: true,
        spreadsheetName: data.spreadsheetName,
        spreadsheetUrl: data.spreadsheetUrl,
        games: data.games,
        plateAppearances: data.plateAppearances,
        pitches: data.pitches,
        boxScoreStats: data.boxScoreStats || []
      };
    }

    case 'GC_SAVE_AND_SYNC_GAME': {
      const bundle = message.payload;
      if (!bundle || !bundle.game) {
        return { ok: false, error: 'Missing game payload.' };
      }
      await upsertStoredGame(bundle, 'local');
      const settings = await getSettings();
      const token = await self.GCSheetsOAuth.getSessionToken();
      const shouldSync = Boolean(message.autoSync && settings.autoSyncOnCapture && settings.spreadsheetId && token);

      const runLog = self.GCRunLogger.createRunLog('single-game', {
        version: getAppVersion(),
        spreadsheetId: settings.spreadsheetId,
        spreadsheetTitle: settings.spreadsheetTitle
      });

      const paCount = (bundle.plateAppearances || []).length;
      const pitchCount = (bundle.pitches || []).length;
      const boxCount = (bundle.boxScoreStats || []).length;

      let syncRes = null;
      let syncStatus = 'Saved locally (auto-sync off or not signed in)';
      if (shouldSync) {
        syncRes = await syncBundleToSheets(bundle, false);
        syncStatus = syncRes.ok ? 'Synced to Google Sheets' : 'Sync failed';
      }

      runLog.logGameResult({
        game: bundle.game,
        paCount,
        pitchCount,
        boxCount,
        endpoints: message.capturedEndpoints || [],
        samplePitches: bundle.pitches || [],
        syncStatus,
        syncError: syncRes && !syncRes.ok ? syncRes.error : ''
      });

      const finalized = runLog.finalize({
        Status: syncRes && !syncRes.ok ? 'Saved (Sync Error)' : (syncRes && syncRes.ok ? 'Captured & Synced' : 'Saved Locally'),
        Plate_Appearances: paCount,
        Pitches: pitchCount,
        Box_Score_Rows: boxCount
      });
      await saveAndEmitRunLog(finalized, settings);

      if (shouldSync) {
        return { ok: true, saved: true, synced: syncRes.ok, syncError: syncRes.error || null, logFilename: finalized.filename };
      }
      return { ok: true, saved: true, synced: false, logFilename: finalized.filename };
    }

    case 'GC_START_BATCH_CAPTURE': {
      if (batchState.running) {
        return { ok: false, error: 'A schedule batch capture is already running.', batch: getBatchSnapshot() };
      }
      const incoming = Array.isArray(message.games) ? message.games : [];
      const existing = await getStoredGames();
      const typeFilter = message.gameTypeFilter || 'all'; // 'all' | 'regular' | 'scrimmage'

      const filtered = incoming.filter((g) => {
        if (!g || !g.url) return false;
        if (g.eventType && g.eventType !== 'game') return false;
        if (typeFilter === 'regular' && g.isScrimmage) return false;
        if (typeFilter === 'scrimmage' && !g.isScrimmage) return false;
        if (message.onlyCompleted && !g.isCompleted) return false;
        if (message.skipCaptured && existing[g.gameId]) return false;
        return true;
      });

      if (!filtered.length) {
        return {
          ok: false,
          error: incoming.length
            ? 'No matching games left to capture (check Game Type filter or uncheck "Skip games already captured").'
            : 'No games found on this Schedule tab.'
        };
      }

      runScheduleBatch(filtered, {
        discoveredCount: incoming.length,
        gameTypeFilter: typeFilter,
        skipCaptured: Boolean(message.skipCaptured),
        onlyCompleted: Boolean(message.onlyCompleted)
      });
      return { ok: true, queued: filtered.length, batch: getBatchSnapshot() };
    }

    case 'GC_GET_BATCH_STATUS': {
      return { ok: true, batch: getBatchSnapshot() };
    }

    case 'GC_STOP_BATCH_CAPTURE': {
      batchState.cancelRequested = true;
      batchState.statusMessage = 'Stopping after current game...';
      return { ok: true, batch: getBatchSnapshot() };
    }

    case 'GC_SYNC_GAME_BY_ID': {
      const all = await getStoredGames();
      const bundle = all[message.gameId];
      if (!bundle) {
        return { ok: false, error: 'Game not found in local storage.' };
      }
      return syncBundleToSheets(bundle, true);
    }

    case 'GC_SYNC_ALL_GAMES': {
      const all = Object.values(await getStoredGames());
      if (!all.length) {
        return { ok: true, total: 0, succeeded: 0, results: [] };
      }
      const settings = await getSettings();
      const runLog = self.GCRunLogger.createRunLog('sync-all', {
        version: getAppVersion(),
        spreadsheetId: settings.spreadsheetId,
        spreadsheetTitle: settings.spreadsheetTitle
      });
      runLog.log('INFO', `Syncing ${all.length} locally stored game(s) to Google Sheets...`);

      await ensureAuthToken(true);
      const results = [];
      let totalPAs = 0;
      let totalPitches = 0;
      for (const bundle of all) {
        const r = await syncBundleToSheets(bundle, false);
        results.push({ game_id: bundle.game.game_id, ...r });
        const paCount = (bundle.plateAppearances || []).length;
        const pitchCount = (bundle.pitches || []).length;
        totalPAs += paCount;
        totalPitches += pitchCount;
        runLog.logGameResult({
          game: bundle.game,
          paCount,
          pitchCount,
          boxCount: (bundle.boxScoreStats || []).length,
          syncStatus: r.ok ? 'Synced to Google Sheets' : 'Sync failed',
          syncError: r.ok ? '' : (r.error || 'Unknown error')
        });
      }
      const succeeded = results.filter((r) => r.ok).length;
      const finalized = runLog.finalize({
        Status: succeeded === results.length ? 'Completed' : 'Partial Failure',
        Games_Synced: `${succeeded}/${results.length}`,
        Total_Plate_Appearances: totalPAs,
        Total_Pitches: totalPitches
      });
      await saveAndEmitRunLog(finalized, settings);
      return { ok: succeeded === results.length, total: results.length, succeeded, results, logFilename: finalized.filename };
    }

    case 'GC_GET_LAST_RUN_LOG': {
      const logs = await getStoredRunLogs();
      if (!logs.length) {
        return { ok: false, error: 'No run log recorded yet. Capture or sync a game first.' };
      }
      return { ok: true, log: logs[0], count: logs.length };
    }

    case 'GC_DELETE_GAME': {
      await deleteStoredGame(message.gameId);
      return { ok: true };
    }

    case 'GC_OPEN_DASHBOARD': {
      const url = extApi.runtime.getURL('src/dashboard.html');
      await extApi.tabs.create({ url });
      return { ok: true };
    }

    default:
      return { ok: false, error: `Unknown message type: ${message.type}` };
  }
}

extApi.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || !message.type) return;

  const promise = handleMessage(message).catch((err) => ({
    ok: false,
    error: err && err.message ? err.message : String(err)
  }));

  if (typeof browser !== 'undefined') {
    return promise;
  }
  promise.then(sendResponse);
  return true;
});
