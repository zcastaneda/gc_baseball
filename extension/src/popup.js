'use strict';

(function () {
  const $ = (id) => document.getElementById(id);
  const extApi = typeof browser !== 'undefined' ? browser : chrome;

  const REQUIRED_ORIGINS = [
    'https://web.gc.com/*',
    'https://sheets.googleapis.com/*',
    'https://oauth2.googleapis.com/*'
  ];

  let state = {
    settings: {},
    games: [],
    signedIn: false,
    redirectUri: '',
    activeTab: null,
    scheduleGames: [],
    batch: null
  };
  let batchPollTimer = null;

  function showFeedback(elId, msg, isOk) {
    const el = $(elId);
    if (!el) return;
    el.textContent = msg;
    el.className = `feedback ${isOk ? 'ok' : 'err'}`;
  }

  function downloadFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const p = extApi.downloads.download({ url, filename, saveAs: true });
    if (p && typeof p.then === 'function') {
      p.finally(() => setTimeout(() => URL.revokeObjectURL(url), 5000));
    } else {
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    }
  }

  async function sendBg(message) {
    try {
      if (typeof browser !== 'undefined') {
        const resp = await browser.runtime.sendMessage(message);
        return resp || { ok: false, error: 'No response from background script.' };
      }
      return await new Promise((resolve) => {
        chrome.runtime.sendMessage(message, (resp) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message });
          } else {
            resolve(resp || { ok: false, error: 'No response from background worker.' });
          }
        });
      });
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  }

  async function getActiveTab() {
    const tabs = await extApi.tabs.query({ active: true, currentWindow: true });
    return tabs && tabs[0] ? tabs[0] : null;
  }

  async function sendToTab(tabId, message) {
    try {
      if (typeof browser !== 'undefined') {
        const resp = await browser.tabs.sendMessage(tabId, message);
        return resp || { ok: false };
      }
      return await new Promise((resolve) => {
        chrome.tabs.sendMessage(tabId, message, (resp) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message });
          } else {
            resolve(resp || { ok: false });
          }
        });
      });
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  }

  async function checkHostPermissions() {
    if (!extApi.permissions || !extApi.permissions.contains) return;
    try {
      const granted = await extApi.permissions.contains({ origins: REQUIRED_ORIGINS });
      const card = $('firefox-perms-card');
      if (card) card.classList.toggle('hidden', Boolean(granted));
    } catch (_) {}
  }

  const grantBtn = $('btn-grant-perms');
  if (grantBtn) {
    grantBtn.addEventListener('click', async () => {
      try {
        const granted = await extApi.permissions.request({ origins: REQUIRED_ORIGINS });
        await checkHostPermissions();
        if (granted) {
          showFeedback('capture-feedback', 'Permissions granted! Reload web.gc.com if it is already open.', true);
          inspectActiveTab();
        }
      } catch (err) {
        showFeedback('capture-feedback', `Permission request failed: ${err.message || err}`, false);
      }
    });
  }

  // Tab switching
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.tab;
      document.querySelectorAll('.tab').forEach((t) => {
        t.classList.toggle('active', t === btn);
        t.setAttribute('aria-selected', String(t === btn));
      });
      document.querySelectorAll('.panel').forEach((p) => {
        p.classList.toggle('active', p.id === `panel-${target}`);
      });
    });
  });

  function renderBatchStatus(batch) {
    state.batch = batch;
    const card = $('schedule-batch-card');
    const startBtn = $('btn-start-batch');
    const stopBtn = $('btn-stop-batch');
    const progWrap = $('batch-progress-wrap');
    const progBar = $('batch-progress-bar');
    const progText = $('batch-progress-text');

    if (batch && (batch.running || batch.total > 0)) {
      card.classList.remove('hidden');
      progWrap.classList.remove('hidden');
      const pct = batch.total ? Math.round((batch.processed / batch.total) * 100) : 0;
      progBar.style.width = `${pct}%`;
      progText.textContent = batch.statusMessage || `${batch.processed}/${batch.total} processed`;
      startBtn.disabled = batch.running;
      stopBtn.classList.toggle('hidden', !batch.running);

      if (batch.running && !batchPollTimer) {
        batchPollTimer = setInterval(async () => {
          const r = await sendBg({ type: 'GC_GET_BATCH_STATUS' });
          if (r.ok && r.batch) {
            renderBatchStatus(r.batch);
            if (!r.batch.running) {
              clearInterval(batchPollTimer);
              batchPollTimer = null;
              await refreshState();
            }
          }
        }, 1200);
      }
    }
  }

  async function refreshState() {
    const res = await sendBg({ type: 'GC_GET_STATE' });
    if (res.ok) {
      state.settings = res.settings || {};
      state.signedIn = Boolean(res.signedIn);
      state.redirectUri = res.redirectUri || '';
      state.games = (res.games || []).sort((a, b) =>
        String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
      );
      renderSettings();
      renderGames();
      if (res.batch) renderBatchStatus(res.batch);
    }
  }

  function updateScheduleSummary(games) {
    const list = games || [];
    state.scheduleGames = list;
    const scrimCount = list.filter((g) => g.isScrimmage).length;
    const regCount = list.length - scrimCount;
    const badge = $('batch-found-badge');
    const breakdown = $('batch-breakdown-text');
    if (badge) badge.textContent = `${list.length} game(s)`;
    if (breakdown) {
      breakdown.textContent = list.length
        ? `${regCount} real game(s) • ${scrimCount} scrimmage(s) detected (practices & other events excluded).`
        : 'Click "Scan Full Schedule" to auto-scroll and detect every game (practices & other events excluded).';
    }
  }

  async function inspectActiveTab() {
    const tab = await getActiveTab();
    state.activeTab = tab;

    const dot = $('status-dot');
    const title = $('status-title');
    const detail = $('status-detail');
    const captureBtn = $('btn-capture-game');
    const batchCard = $('schedule-batch-card');

    if (!tab || !tab.url || !tab.url.startsWith('https://web.gc.com/')) {
      dot.className = 'status-dot warn';
      title.textContent = 'Not on web.gc.com';
      detail.innerHTML = 'Sign in at <strong>web.gc.com</strong>, open a team <strong>Schedule</strong> tab (for batch capture) or a game\'s <strong>Plays</strong> tab.';
      captureBtn.disabled = true;
      return;
    }

    const resp = await sendToTab(tab.id, { type: 'GC_GET_PAGE_STATUS' });
    if (!resp.ok) {
      dot.className = 'status-dot warn';
      title.textContent = 'Reload GameChanger tab';
      detail.textContent = 'Refresh the web.gc.com page once so the passive listener attaches.';
      captureBtn.disabled = true;
      return;
    }

    if (resp.isSchedulePage) {
      batchCard.classList.remove('hidden');
      updateScheduleSummary(resp.scheduleGames || []);
      dot.className = state.scheduleGames.length ? 'status-dot ready' : 'status-dot warn';
      const teamLabel = [resp.meta && resp.meta.team_name, resp.meta && resp.meta.season_year].filter(Boolean).join(' • ');
      title.textContent = teamLabel ? `Schedule: ${teamLabel}` : 'Team Schedule Detected';
      detail.textContent = state.scheduleGames.length
        ? `Currently seeing ${state.scheduleGames.length} game(s) — click "Scan Full Schedule" or "Batch Capture" to auto-scroll and capture all games.`
        : 'Click "Scan Full Schedule" below to scroll and detect all games on this schedule.';
      captureBtn.disabled = true;
      return;
    }

    captureBtn.disabled = false;
    if (resp.payloadCount > 0 || resp.hasDomPlays) {
      dot.className = 'status-dot ready';
      title.textContent = `${resp.meta.away_team} vs ${resp.meta.home_team}`;
      const teamTag = [resp.meta && resp.meta.team_name, resp.meta && resp.meta.season_year].filter(Boolean).join(' • ');
      detail.textContent = `${teamTag ? `${teamTag} — ` : ''}Ready (${resp.payloadCount} API response(s)${resp.hasDomPlays ? ' + Plays tab' : ''}).`;
    } else {
      dot.className = 'status-dot warn';
      title.textContent = 'Connected to web.gc.com';
      detail.textContent = 'Open a team Schedule tab for batch capture, or open a game to capture its Plays & Box Score.';
    }
  }

  function renderSettings() {
    $('input-redirect-uri').value = state.redirectUri || '';
    $('input-client-id').value = state.settings.oauthClientId || '';
    $('check-auto-sync').checked = state.settings.autoSyncOnCapture !== false;
    if ($('check-auto-log')) {
      $('check-auto-log').checked = state.settings.autoDownloadRunLog !== false;
    }

    const dot = $('oauth-dot');
    const statusTitle = $('oauth-status-title');
    const signOutBtn = $('btn-google-signout');
    const signInBtn = $('btn-google-signin');

    if (state.signedIn) {
      dot.className = 'status-dot ready';
      statusTitle.textContent = 'Signed in to Google (drive.file only)';
      signOutBtn.classList.remove('hidden');
      signInBtn.textContent = 'Reconnect Google';
    } else {
      dot.className = 'status-dot warn';
      statusTitle.textContent = 'Not signed in to Google';
      signOutBtn.classList.add('hidden');
      signInBtn.textContent = 'Sign In with Google';
    }

    const sheetTitle = $('linked-sheet-title');
    const openLink = $('link-open-sheet');
    if (state.settings.spreadsheetId) {
      sheetTitle.textContent = state.settings.spreadsheetTitle || 'GameChanger Pitch & Play Log';
      openLink.href = state.settings.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${state.settings.spreadsheetId}`;
      openLink.classList.remove('hidden');
    } else {
      sheetTitle.textContent = 'No dedicated sheet created yet';
      openLink.classList.add('hidden');
    }
  }

  function renderGames() {
    const badge = $('games-count-badge');
    const summary = $('games-summary-text');
    const list = $('games-list');

    badge.textContent = String(state.games.length);
    const totalPitches = state.games.reduce((sum, g) => sum + (g.pitches ? g.pitches.length : 0), 0);
    summary.textContent = `${state.games.length} game(s) • ${totalPitches} pitches`;

    if (state.games.length === 0) {
      list.innerHTML =
        '<div class="empty-state">No games captured yet. Open any game on <strong>web.gc.com</strong> and click <strong>Capture Current Game</strong>.</div>';
      return;
    }

    list.innerHTML = '';
    for (const bundle of state.games) {
      const g = bundle.game;
      const card = document.createElement('div');
      card.className = 'game-item';
      const synced = bundle.syncStatus === 'synced';
      const isScrim = Boolean(g.is_scrimmage || g.game_type === 'scrimmage');
      const teamSeasonTag = [g.team_name, g.season_year].filter(Boolean).join(' • ');
      card.innerHTML = `
        <div class="game-top">
          <div class="game-title">${escapeHtml(g.away_team)} ${g.away_score} – ${g.home_score} ${escapeHtml(g.home_team)}</div>
          <div style="display:flex;gap:4px;">
            ${isScrim ? '<span class="pill local">Scrimmage</span>' : ''}
            <span class="pill ${synced ? 'synced' : 'local'}">${synced ? 'Synced' : 'Local'}</span>
          </div>
        </div>
        <div class="game-meta">
          ${teamSeasonTag ? `<strong>${escapeHtml(teamSeasonTag)}</strong> &bull; ` : ''}${escapeHtml(g.game_date)} &bull; ${isScrim ? 'Scrimmage' : 'Real Game'} &bull; ${bundle.plateAppearances.length} PA &bull; ${bundle.pitches.length} pitches
        </div>
        <div class="game-actions">
          <button class="btn btn-secondary btn-xs" data-act="sync">Sync Sheet</button>
          <button class="btn btn-ghost btn-xs" data-act="csv">Pitches CSV</button>
          <button class="btn btn-ghost btn-xs" data-act="del">Delete</button>
        </div>
      `;

      card.querySelector('[data-act="sync"]').addEventListener('click', async (e) => {
        e.target.disabled = true;
        e.target.textContent = 'Syncing...';
        const r = await sendBg({ type: 'GC_SYNC_GAME_BY_ID', gameId: g.game_id });
        await refreshState();
        if (!r.ok) {
          alert(`Sync failed: ${r.error}`);
        }
      });

      card.querySelector('[data-act="csv"]').addEventListener('click', () => {
        const csv = window.GCParser.toCSV(bundle.pitches);
        downloadFile(`${g.game_id}-pitches.csv`, csv, 'text/csv;charset=utf-8');
      });

      card.querySelector('[data-act="del"]').addEventListener('click', async () => {
        await sendBg({ type: 'GC_DELETE_GAME', gameId: g.game_id });
        await refreshState();
      });

      list.appendChild(card);
    }
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // Capture & Dashboard actions
  $('btn-open-dashboard').addEventListener('click', () => {
    sendBg({ type: 'GC_OPEN_DASHBOARD' });
  });

  $('btn-scan-schedule').addEventListener('click', async () => {
    if (!state.activeTab) return;
    const btn = $('btn-scan-schedule');
    btn.disabled = true;
    btn.textContent = 'Scanning...';
    const disc = await sendToTab(state.activeTab.id, { type: 'GC_DISCOVER_SCHEDULE', fullScroll: true });
    btn.disabled = false;
    btn.textContent = 'Scan Full Schedule';
    const games = (disc && disc.games) || [];
    updateScheduleSummary(games);
    const scrimN = games.filter((g) => g.isScrimmage).length;
    showFeedback(
      'capture-feedback',
      games.length
        ? `Found ${games.length} GameChanger game(s): ${games.length - scrimN} real, ${scrimN} scrimmage (non-games excluded).`
        : 'No games found on this Schedule tab.',
      games.length > 0
    );
  });

  $('btn-start-batch').addEventListener('click', async () => {
    if (!state.activeTab) return;
    const startBtn = $('btn-start-batch');
    startBtn.disabled = true;
    startBtn.textContent = 'Scanning...';

    // Always perform a full-scroll scan so virtualized/lazy-loaded games are never missed
    const disc = await sendToTab(state.activeTab.id, { type: 'GC_DISCOVER_SCHEDULE', fullScroll: true });
    const games = (disc && disc.games) || state.scheduleGames || [];
    updateScheduleSummary(games);

    startBtn.disabled = false;
    startBtn.textContent = 'Batch Capture';

    if (!games.length) {
      showFeedback('capture-feedback', 'No GameChanger games found on this Schedule page.', false);
      return;
    }
    const skipCaptured = $('check-skip-captured').checked;
    const onlyCompleted = $('check-completed-only').checked;
    const gameTypeFilter = ($('select-game-type') && $('select-game-type').value) || 'all';

    const res = await sendBg({
      type: 'GC_START_BATCH_CAPTURE',
      games,
      skipCaptured,
      onlyCompleted,
      gameTypeFilter
    });

    if (!res.ok) {
      showFeedback('capture-feedback', res.error || 'Could not start batch capture.', false);
      return;
    }
    if (res.batch) renderBatchStatus(res.batch);
    showFeedback('capture-feedback', `Started batch capture for ${res.queued} game(s) in a background tab.`, true);
  });

  $('btn-stop-batch').addEventListener('click', async () => {
    const res = await sendBg({ type: 'GC_STOP_BATCH_CAPTURE' });
    if (res.batch) renderBatchStatus(res.batch);
  });

  $('btn-capture-game').addEventListener('click', async () => {
    if (!state.activeTab) return;
    const btn = $('btn-capture-game');
    btn.disabled = true;
    btn.textContent = 'Capturing Plays & Stats...';

    const captured = await sendToTab(state.activeTab.id, { type: 'GC_CAPTURE_GAME_AUTOMATED' });
    if (!captured.ok || !captured.data || !captured.data.game) {
      showFeedback(
        'capture-feedback',
        'No play-by-play or box score stats detected yet. Open a game on web.gc.com and try again.',
        false
      );
      btn.disabled = false;
      btn.textContent = 'Capture Current Game (Plays + Stats)';
      return;
    }

    const saved = await sendBg({
      type: 'GC_SAVE_AND_SYNC_GAME',
      payload: captured.data,
      capturedEndpoints: captured.capturedEndpoints || [],
      autoSync: true
    });

    await refreshState();
    btn.disabled = false;
    btn.textContent = 'Capture Current Game (Plays + Stats)';

    const pCount = (captured.data.pitches || []).length;
    const paCount = (captured.data.plateAppearances || []).length;
    const boxCount = (captured.data.boxScoreStats || []).length;

    if (saved.ok && saved.synced) {
      showFeedback('capture-feedback', `Captured & synced ${paCount} PA, ${pCount} pitches & ${boxCount} box-score rows!`, true);
    } else if (saved.ok && saved.syncError) {
      showFeedback('capture-feedback', `Saved locally (${paCount} PA / ${pCount} pitches / ${boxCount} box rows). Sync error: ${saved.syncError}`, false);
    } else if (saved.ok) {
      showFeedback('capture-feedback', `Saved locally (${paCount} PA / ${pCount} pitches / ${boxCount} box rows). Sign in on Private Sync to push.`, true);
    } else {
      showFeedback('capture-feedback', saved.error || 'Failed to save game.', false);
    }
  });

  $('btn-sync-all').addEventListener('click', async () => {
    const btn = $('btn-sync-all');
    btn.disabled = true;
    btn.textContent = 'Syncing...';
    const res = await sendBg({ type: 'GC_SYNC_ALL_GAMES' });
    await refreshState();
    btn.disabled = false;
    btn.textContent = 'Sync All to Sheet';

    if (!res.ok && res.error) {
      showFeedback('capture-feedback', res.error, false);
    } else if (res.total === 0) {
      showFeedback('capture-feedback', 'No captured games to sync yet.', false);
    } else if (res.ok) {
      showFeedback('capture-feedback', `Synced all ${res.succeeded} game(s) privately to your Google Sheet.`, true);
    } else {
      const firstErr = (res.results || []).find((r) => !r.ok);
      showFeedback(
        'capture-feedback',
        `Synced ${res.succeeded}/${res.total} games. Error: ${firstErr ? firstErr.error : 'Check Private Sync tab.'}`,
        false
      );
    }
  });

  if ($('btn-download-log')) {
    $('btn-download-log').addEventListener('click', async () => {
      const res = await sendBg({ type: 'GC_GET_LAST_RUN_LOG' });
      if (!res.ok || !res.log) {
        showFeedback('capture-feedback', (res && res.error) || 'No run log recorded yet.', false);
        return;
      }
      const baseName = String(res.log.filename || 'gc-sync-run.log').split('/').pop();
      downloadFile(baseName, res.log.content, 'text/plain;charset=utf-8');
      showFeedback('capture-feedback', `Downloaded run log (${baseName}).`, true);
    });
  }

  $('btn-export-raw').addEventListener('click', async () => {
    if (!state.activeTab || !state.activeTab.url.startsWith('https://web.gc.com/')) {
      showFeedback('capture-feedback', 'Open a web.gc.com game tab first to inspect raw API payloads.', false);
      return;
    }
    const raw = await sendToTab(state.activeTab.id, { type: 'GC_GET_RAW_PAYLOADS' });
    if (!raw.ok || !raw.payloads || raw.payloads.length === 0) {
      showFeedback('capture-feedback', 'No GC API JSON responses captured on this tab yet. Reload or open the Plays tab.', false);
      return;
    }
    downloadFile(
      `gc-raw-payloads-${Date.now()}.json`,
      JSON.stringify(raw, null, 2),
      'application/json'
    );
    showFeedback('capture-feedback', `Exported ${raw.payloads.length} raw GC API payload(s).`, true);
  });

  $('btn-parse-paste').addEventListener('click', async () => {
    const text = $('paste-text').value.trim();
    if (!text) {
      showFeedback('capture-feedback', 'Paste GameChanger play-by-play text first.', false);
      return;
    }
    const parsed = window.GCParser.parsePlayByPlayText(text, {
      team_name: ($('paste-team') && $('paste-team').value.trim()) || '',
      season_year: ($('paste-season') && $('paste-season').value.trim()) || '',
      away_team: $('paste-away').value.trim() || 'Away Team',
      home_team: $('paste-home').value.trim() || 'Home Team',
      source: 'gc-manual-paste'
    });
    if (!parsed.plateAppearances.length) {
      showFeedback('capture-feedback', 'Could not detect plate appearances in pasted text.', false);
      return;
    }
    const saved = await sendBg({
      type: 'GC_SAVE_AND_SYNC_GAME',
      payload: parsed,
      autoSync: true
    });
    await refreshState();
    $('paste-text').value = '';
    showFeedback(
      'capture-feedback',
      `Parsed ${parsed.plateAppearances.length} PA / ${parsed.pitches.length} pitches${saved.synced ? ' & synced to your private Google Sheet!' : ' (saved locally).'}`,
      true
    );
  });

  $('btn-export-all-csv').addEventListener('click', () => {
    const allPitches = state.games.flatMap((g) => g.pitches || []);
    if (!allPitches.length) return;
    const csv = window.GCParser.toCSV(allPitches);
    downloadFile(`gamechanger-all-pitches-${new Date().toISOString().slice(0, 10)}.csv`, csv, 'text/csv;charset=utf-8');
  });

  // Private OAuth Sync actions
  $('btn-copy-redirect').addEventListener('click', async () => {
    const val = $('input-redirect-uri').value;
    if (!val) return;
    await navigator.clipboard.writeText(val);
    showFeedback('settings-feedback', 'Copied Redirect URI to clipboard.', true);
  });

  $('btn-google-signin').addEventListener('click', async () => {
    const cid = $('input-client-id').value.trim();
    if (!cid) {
      showFeedback('settings-feedback', 'Paste your Google OAuth Client ID first.', false);
      return;
    }
    const btn = $('btn-google-signin');
    btn.disabled = true;
    btn.textContent = 'Signing in...';
    const res = await sendBg({ type: 'GC_OAUTH_SIGN_IN', oauthClientId: cid });
    btn.disabled = false;
    await refreshState();
    if (res.ok) {
      showFeedback('settings-feedback', 'Signed in! Scope is restricted strictly to drive.file (only sheets created by this extension).', true);
    } else {
      showFeedback('settings-feedback', res.error || 'Google sign-in failed.', false);
    }
  });

  $('btn-google-signout').addEventListener('click', async () => {
    await sendBg({ type: 'GC_OAUTH_SIGN_OUT' });
    await refreshState();
    showFeedback('settings-feedback', 'Signed out and revoked session token.', true);
  });

  $('btn-create-sheet').addEventListener('click', async () => {
    const btn = $('btn-create-sheet');
    btn.disabled = true;
    btn.textContent = 'Creating...';
    const res = await sendBg({ type: 'GC_CREATE_SHEET', title: 'GameChanger Pitch & Play Log' });
    btn.disabled = false;
    btn.textContent = 'Create Dedicated Sheet';
    await refreshState();
    if (res.ok) {
      const sheetName = (res.created && res.created.title) || 'your private Google Sheet';
      showFeedback('settings-feedback', `Created "${sheetName}" with all 7 tabs, formulas, and charts!`, true);
    } else {
      showFeedback('settings-feedback', res.error || 'Failed to create sheet.', false);
    }
  });

  $('btn-test-connection').addEventListener('click', async () => {
    const btn = $('btn-test-connection');
    btn.disabled = true;
    btn.textContent = 'Verifying...';
    const res = await sendBg({ type: 'GC_TEST_CONNECTION' });
    btn.disabled = false;
    btn.textContent = 'Verify Access';
    if (res.ok) {
      showFeedback('settings-feedback', `Connected privately to "${res.spreadsheetName}" (${res.gamesCount} synced games).`, true);
    } else {
      showFeedback('settings-feedback', res.error || 'Verification failed.', false);
    }
  });

  $('check-auto-sync').addEventListener('change', async (e) => {
    await sendBg({
      type: 'GC_SAVE_SETTINGS',
      settings: {
        oauthClientId: $('input-client-id').value.trim(),
        autoSyncOnCapture: e.target.checked
      }
    });
  });

  if ($('check-auto-log')) {
    $('check-auto-log').addEventListener('change', async (e) => {
      await sendBg({
        type: 'GC_SAVE_SETTINGS',
        settings: {
          autoDownloadRunLog: e.target.checked
        }
      });
    });
  }

  function renderAppVersion() {
    try {
      const version = extApi && extApi.runtime && typeof extApi.runtime.getManifest === 'function'
        ? extApi.runtime.getManifest().version
        : '';
      if (!version) return;
      const badge = $('app-version');
      if (badge) badge.textContent = `v${version}`;
      document.title = `GC Pitch & Play Sync v${version}`;
    } catch (_) {}
  }

  // Init
  renderAppVersion();
  checkHostPermissions();
  refreshState();
  inspectActiveTab();
})();
