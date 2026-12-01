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

const extApi = typeof browser !== 'undefined' ? browser : chrome;

const STORAGE_KEYS = {
  GAMES: 'gc_captured_games_v1',
  SETTINGS: 'gc_sync_settings_v2'
};

const DEFAULT_SETTINGS = {
  oauthClientId: '',
  spreadsheetId: '',
  spreadsheetUrl: '',
  spreadsheetTitle: '',
  autoSyncOnCapture: true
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
  helperTabId: null
};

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
async function runScheduleBatch(queue) {
  batchState.running = true;
  batchState.cancelRequested = false;
  batchState.total = queue.length;
  batchState.processed = 0;
  batchState.succeeded = 0;
  batchState.failed = 0;
  batchState.synced = 0;
  batchState.currentTitle = '';
  batchState.statusMessage = `Starting batch capture for ${queue.length} game(s)...`;

  const settings = await getSettings();
  const hasToken = Boolean(await self.GCSheetsOAuth.getSessionToken());
  const canAutoSync = Boolean(settings.autoSyncOnCapture && settings.spreadsheetId && hasToken);

  let helperTab = null;

  try {
    helperTab = await extApi.tabs.create({ url: queue[0].url, active: false });
    batchState.helperTabId = helperTab.id;

    for (let i = 0; i < queue.length; i++) {
      if (batchState.cancelRequested) {
        batchState.statusMessage = `Stopped after ${batchState.processed}/${batchState.total} games.`;
        break;
      }

      const item = queue[i];
      batchState.currentTitle = item.title || item.gameId;
      batchState.statusMessage = `(${i + 1}/${queue.length}) Loading ${batchState.currentTitle}...`;

      if (i > 0) {
        await extApi.tabs.update(helperTab.id, { url: item.url });
      }
      await waitForTabComplete(helperTab.id, 15000);
      await sleep(2200); // Allow GC React SPA to hydrate & fetch game JSON

      if (batchState.cancelRequested) break;

      batchState.statusMessage = `(${i + 1}/${queue.length}) Extracting Plays & Stats: ${batchState.currentTitle}...`;

      let captured = null;
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          captured = await sendMessageToTab(helperTab.id, { type: 'GC_CAPTURE_GAME_AUTOMATED' });
          if (captured && captured.ok && captured.data && captured.data.game) break;
        } catch (err) {
          if (attempt === 2) {
            batchState.statusMessage = `(${i + 1}/${queue.length}) Skipped ${batchState.currentTitle}: ${err.message || err}`;
          }
        }
        if (attempt === 1 && !batchState.cancelRequested) {
          batchState.statusMessage = `(${i + 1}/${queue.length}) Retrying ${batchState.currentTitle}...`;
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
        captured.data.game.is_scrimmage = isScrim;
        captured.data.game.game_type = gameType;
        if (Array.isArray(captured.data.boxScoreStats)) {
          for (const row of captured.data.boxScoreStats) {
            row.game_type = gameType;
          }
        }

        await upsertStoredGame(captured.data, 'local');
        batchState.succeeded += 1;

        if (canAutoSync) {
          batchState.statusMessage = `(${i + 1}/${queue.length}) Syncing ${batchState.currentTitle} to Google Sheets...`;
          const syncRes = await syncBundleToSheets(captured.data, false);
          if (syncRes.ok) batchState.synced += 1;
        }
      } else {
        batchState.failed += 1;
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
    batchState.statusMessage = `Batch error: ${err && err.message ? err.message : String(err)}`;
  } finally {
    if (helperTab && helperTab.id) {
      try {
        await extApi.tabs.remove(helperTab.id);
      } catch (_) {}
    }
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
    statusMessage: batchState.statusMessage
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
      if (shouldSync) {
        const syncRes = await syncBundleToSheets(bundle, false);
        return { ok: true, saved: true, synced: syncRes.ok, syncError: syncRes.error || null };
      }
      return { ok: true, saved: true, synced: false };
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

      runScheduleBatch(filtered);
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
      await ensureAuthToken(true);
      const results = [];
      for (const bundle of all) {
        const r = await syncBundleToSheets(bundle, false);
        results.push({ game_id: bundle.game.game_id, ...r });
      }
      const succeeded = results.filter((r) => r.ok).length;
      return { ok: succeeded === results.length, total: results.length, succeeded, results };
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
