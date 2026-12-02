'use strict';

(function () {
  const $ = (id) => document.getElementById(id);

  const extApi = typeof browser !== 'undefined' ? browser : (typeof chrome !== 'undefined' ? chrome : null);
  const isExtensionEnv = Boolean(
    extApi &&
    extApi.storage &&
    extApi.storage.local &&
    extApi.runtime &&
    extApi.runtime.id
  );

  async function sendExtMessage(msg) {
    if (!isExtensionEnv) return { ok: false, error: 'Not running inside extension.' };
    if (typeof browser !== 'undefined') {
      return browser.runtime.sendMessage(msg);
    }
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(msg, (resp) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
        } else {
          resolve(resp || { ok: false });
        }
      });
    });
  }

  const LS_KEY_SHEETS = 'gc_dashboard_sheets_cfg_v1';

  const state = {
    source: 'sample', // 'sample' | 'extension' | 'sheets' | 'custom'
    raw: { games: [], plateAppearances: [], pitches: [] },
    filters: {
      teamName: 'all',
      seasonYear: 'all',
      gameType: 'all',
      gameId: 'all',
      pitcher: 'all',
      batter: 'all',
      inning: 'all',
      countSituation: 'all',
      exactCount: null, // e.g. '0-2' clicked in Count Matrix
      search: ''
    },
    sheetsConfig: {
      appsScriptUrl: '',
      syncToken: '',
      spreadsheetName: ''
    }
  };

  function fmtPct(v) {
    return `${(Number(v) || 0).toFixed(1)}%`;
  }

  function fmtAvg(v) {
    const n = Number(v) || 0;
    if (n >= 1) return n.toFixed(3);
    return n.toFixed(3).replace(/^0/, '');
  }

  function esc(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function loadSavedSheetsConfig() {
    try {
      const saved = JSON.parse(localStorage.getItem(LS_KEY_SHEETS) || '{}');
      state.sheetsConfig = { ...state.sheetsConfig, ...saved };
    } catch (_) {}

    $('sync-url').value = state.sheetsConfig.appsScriptUrl || '';
    $('sync-token').value = state.sheetsConfig.syncToken || '';
  }

  function persistSheetsConfig() {
    try {
      localStorage.setItem(LS_KEY_SHEETS, JSON.stringify(state.sheetsConfig));
    } catch (_) {}
  }

  function normalizeDataset(raw) {
    const normalizeBool = (v) => v === true || String(v).toLowerCase() === 'true';
    return {
      games: raw.games || [],
      plateAppearances: (raw.plateAppearances || []).map((pa) => ({
        ...pa,
        inning: Number(pa.inning || 1),
        pitches_in_pa: Number(pa.pitches_in_pa || 0),
        rbi: Number(pa.rbi || 0),
        runs_scored: Number(pa.runs_scored || 0)
      })),
      pitches: (raw.pitches || []).map((p) => ({
        ...p,
        inning: Number(p.inning || 1),
        pitch_in_pa: Number(p.pitch_in_pa || 1),
        balls_before: Number(p.balls_before || 0),
        strikes_before: Number(p.strikes_before || 0),
        is_strike: normalizeBool(p.is_strike),
        is_ball: normalizeBool(p.is_ball),
        is_swing: normalizeBool(p.is_swing),
        is_whiff: normalizeBool(p.is_whiff),
        is_foul: normalizeBool(p.is_foul),
        is_in_play: normalizeBool(p.is_in_play)
      }))
    };
  }

  function setDataset(dataset, sourceType, caption) {
    state.source = sourceType;
    state.raw = normalizeDataset(dataset);
    $('source-caption').textContent = caption;
    document.querySelectorAll('.pill-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.source === sourceType);
    });
    $('btn-refresh-sheets').classList.toggle('hidden', sourceType !== 'sheets');
    populateFilterDropdowns();
    renderAll();
  }

  function loadSampleData() {
    const sample = window.GCSampleData.buildSampleDataset(window.GCParser);
    setDataset(
      sample,
      'sample',
      `Sample Season (${sample.games.length} Games • ${sample.pitches.length} Pitches) • Connect Google Sheets or Extension for Live Sync`
    );
  }

  async function loadExtensionData() {
    if (!isExtensionEnv) return;
    try {
      const res = await extApi.storage.local.get('gc_captured_games_v1');
      const map = (res && res.gc_captured_games_v1) || {};
      const bundles = Object.values(map);
      if (bundles.length === 0) {
        loadSampleData();
        return;
      }
      const combined = {
        games: bundles.map((b) => b.game),
        plateAppearances: bundles.flatMap((b) => b.plateAppearances || []),
        pitches: bundles.flatMap((b) => b.pitches || [])
      };
      setDataset(
        combined,
        'extension',
        `Extension Local Storage (${combined.games.length} Games • ${combined.pitches.length} Pitches)`
      );
    } catch (_) {
      loadSampleData();
    }
  }

  async function pullFromGoogleSheets(url, token) {
    if (isExtensionEnv && !url) {
      showBanner('sync-status-msg', 'Loading live data privately from your OAuth-linked Google Sheet...', true);
      try {
        const resp = await sendExtMessage({ type: 'GC_PULL_FROM_SHEETS', interactive: true });
        if (!resp || !resp.ok) {
          showBanner('sync-status-msg', (resp && resp.error) || 'Sign in on the extension Private Sync tab first.', false);
          return;
        }
        setDataset(
          resp,
          'sheets',
          `Private Google Sheet (OAuth drive.file): ${resp.spreadsheetName} (${(resp.games || []).length} Games • ${(resp.pitches || []).length} Pitches)`
        );
        showBanner(
          'sync-status-msg',
          `Loaded ${(resp.games || []).length} game(s) & ${(resp.pitches || []).length} pitches privately from "${resp.spreadsheetName}".`,
          true
        );
      } catch (err) {
        showBanner('sync-status-msg', err && err.message ? err.message : String(err), false);
      }
      return;
    }

    const targetUrl = (url || state.sheetsConfig.appsScriptUrl || '').trim();
    const targetToken = (token !== undefined ? token : state.sheetsConfig.syncToken || '').trim();
    if (!targetUrl) {
      showBanner('sync-status-msg', 'For maximum security, open this dashboard from the Firefox Extension (Private OAuth drive.file).', false);
      return;
    }

    state.sheetsConfig.appsScriptUrl = targetUrl;
    state.sheetsConfig.syncToken = targetToken;
    persistSheetsConfig();

    showBanner('sync-status-msg', 'Fetching live play-by-play and pitch data from Google Sheets...', true);

    try {
      const u = new URL(targetUrl);
      u.searchParams.set('action', 'data');
      if (targetToken) u.searchParams.set('token', targetToken);

      const res = await fetch(u.toString(), { method: 'GET', redirect: 'follow' });
      const text = await res.text();
      const json = JSON.parse(text);

      if (!json.ok) {
        showBanner('sync-status-msg', json.error || 'Apps Script returned an error.', false);
        return;
      }

      state.sheetsConfig.spreadsheetName = json.spreadsheetName || 'Google Sheet';
      persistSheetsConfig();
      setDataset(
        json,
        'sheets',
        `Live Google Sheet: ${state.sheetsConfig.spreadsheetName} (${(json.games || []).length} Games • ${(json.pitches || []).length} Pitches)`
      );
      showBanner(
        'sync-status-msg',
        `Loaded ${(json.games || []).length} game(s), ${(json.plateAppearances || []).length} PA, and ${(json.pitches || []).length} pitches from "${state.sheetsConfig.spreadsheetName}".`,
        true
      );
    } catch (err) {
      showBanner('sync-status-msg', `Failed to load Google Sheet: ${err.message || err}`, false);
    }
  }

  async function pushActiveGamesToSheets() {
    const targetUrl = ($('sync-url').value || state.sheetsConfig.appsScriptUrl || '').trim();
    const targetToken = ($('sync-token').value || state.sheetsConfig.syncToken || '').trim();
    if (!targetUrl) {
      showBanner('sync-status-msg', 'Enter your Google Apps Script Web App URL first.', false);
      return;
    }
    if (!state.raw.games.length) {
      showBanner('sync-status-msg', 'No games loaded to push.', false);
      return;
    }

    showBanner('sync-status-msg', `Pushing ${state.raw.games.length} game(s) to Google Sheets...`, true);
    let okCount = 0;

    for (const game of state.raw.games) {
      const pas = state.raw.plateAppearances.filter((pa) => pa.game_id === game.game_id);
      const pitches = state.raw.pitches.filter((p) => p.game_id === game.game_id);
      try {
        const resp = await fetch(targetUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({
            action: 'sync_game',
            token: targetToken,
            game,
            plateAppearances: pas,
            pitches
          }),
          redirect: 'follow'
        });
        const json = JSON.parse(await resp.text());
        if (json.ok) okCount += 1;
      } catch (err) {
        showBanner('sync-status-msg', `Push failed on ${game.game_id}: ${err.message}`, false);
        return;
      }
    }

    showBanner('sync-status-msg', `Synced ${okCount}/${state.raw.games.length} game(s) to Google Sheets!`, true);
  }

  function showBanner(elId, msg, isOk) {
    const el = $(elId);
    if (!el) return;
    el.textContent = msg;
    el.className = `status-banner ${isOk ? 'ok' : 'err'}`;
  }

  function populateFilterDropdowns() {
    const teamSel = $('filter-team');
    const seasonSel = $('filter-season');
    const gameSel = $('filter-game');
    const pitchSel = $('filter-pitcher');
    const batSel = $('filter-batter');

    const prevTeam = state.filters.teamName;
    const prevSeason = state.filters.seasonYear;
    const prevGame = state.filters.gameId;
    const prevPitcher = state.filters.pitcher;
    const prevBatter = state.filters.batter;

    if (teamSel) {
      const teams = [...new Set(state.raw.games.map((g) => g.team_name).filter(Boolean))].sort();
      teamSel.innerHTML = '<option value="all">All Teams</option>';
      for (const t of teams) {
        const opt = document.createElement('option');
        opt.value = t;
        opt.textContent = t;
        teamSel.appendChild(opt);
      }
      teamSel.value = [...teamSel.options].some((o) => o.value === prevTeam) ? prevTeam : 'all';
      state.filters.teamName = teamSel.value;
    }

    if (seasonSel) {
      const seasons = [...new Set(state.raw.games.map((g) => g.season_year).filter(Boolean))].sort().reverse();
      seasonSel.innerHTML = '<option value="all">All Seasons</option>';
      for (const s of seasons) {
        const opt = document.createElement('option');
        opt.value = s;
        opt.textContent = s;
        seasonSel.appendChild(opt);
      }
      seasonSel.value = [...seasonSel.options].some((o) => o.value === prevSeason) ? prevSeason : 'all';
      state.filters.seasonYear = seasonSel.value;
    }

    gameSel.innerHTML = '<option value="all">All Games</option>';
    for (const g of state.raw.games) {
      const opt = document.createElement('option');
      opt.value = g.game_id;
      const isScrim = g.is_scrimmage === true || String(g.is_scrimmage).toLowerCase() === 'true' || g.game_type === 'scrimmage';
      const tsTag = [g.team_name, g.season_year].filter(Boolean).join(' • ');
      opt.textContent = `${tsTag ? `[${tsTag}] ` : ''}${g.game_date}${isScrim ? ' [Scrimmage]' : ''} • ${g.away_team} ${g.away_score}-${g.home_score} ${g.home_team}`;
      gameSel.appendChild(opt);
    }

    const pitchers = [...new Set(state.raw.pitches.map((p) => p.pitcher).filter(Boolean))].sort();
    pitchSel.innerHTML = '<option value="all">All Pitchers</option>';
    for (const p of pitchers) {
      const opt = document.createElement('option');
      opt.value = p;
      opt.textContent = p;
      pitchSel.appendChild(opt);
    }

    const batters = [...new Set(state.raw.plateAppearances.map((pa) => pa.batter).filter(Boolean))].sort();
    batSel.innerHTML = '<option value="all">All Batters</option>';
    for (const b of batters) {
      const opt = document.createElement('option');
      opt.value = b;
      opt.textContent = b;
      batSel.appendChild(opt);
    }

    gameSel.value = [...gameSel.options].some((o) => o.value === prevGame) ? prevGame : 'all';
    pitchSel.value = [...pitchSel.options].some((o) => o.value === prevPitcher) ? prevPitcher : 'all';
    batSel.value = [...batSel.options].some((o) => o.value === prevBatter) ? prevBatter : 'all';
  }

  function matchInning(inn, mode) {
    if (mode === 'all') return true;
    const n = Number(inn || 1);
    if (mode === '1-3') return n >= 1 && n <= 3;
    if (mode === '4-6') return n >= 4 && n <= 6;
    if (mode === '7+') return n >= 7;
    return true;
  }

  function matchCount(p) {
    if (state.filters.exactCount) {
      return p.count_before === state.filters.exactCount;
    }
    const mode = state.filters.countSituation;
    if (mode === 'all') return true;
    const b = Number(p.balls_before);
    const s = Number(p.strikes_before);
    if (mode === '0-0') return b === 0 && s === 0;
    if (mode === 'ahead') return s > b;
    if (mode === 'behind') return b > s;
    if (mode === 'two-strike') return s === 2;
    if (mode === '3-2') return b === 3 && s === 2;
    return true;
  }

  function isGameScrimmage(g) {
    return Boolean(g && (g.is_scrimmage === true || String(g.is_scrimmage).toLowerCase() === 'true' || g.game_type === 'scrimmage'));
  }

  function getFilteredData() {
    const f = state.filters;

    const games = state.raw.games.filter((g) => {
      if (f.teamName !== 'all' && (g.team_name || '') !== f.teamName) return false;
      if (f.seasonYear !== 'all' && (g.season_year || '') !== f.seasonYear) return false;
      if (f.gameType === 'regular' && isGameScrimmage(g)) return false;
      if (f.gameType === 'scrimmage' && !isGameScrimmage(g)) return false;
      if (f.gameId !== 'all' && g.game_id !== f.gameId) return false;
      return true;
    });

    const hasGameLevelFilter = f.teamName !== 'all' || f.seasonYear !== 'all' || f.gameType !== 'all';
    const allowedGameIds = hasGameLevelFilter ? new Set(games.map((g) => g.game_id)) : null;

    const pitches = state.raw.pitches.filter((p) => {
      if (allowedGameIds && !allowedGameIds.has(p.game_id)) return false;
      if (f.gameId !== 'all' && p.game_id !== f.gameId) return false;
      if (f.pitcher !== 'all' && p.pitcher !== f.pitcher) return false;
      if (f.batter !== 'all' && p.batter !== f.batter) return false;
      if (!matchInning(p.inning, f.inning)) return false;
      if (!matchCount(p)) return false;
      return true;
    });

    const allowedPaIds =
      f.countSituation !== 'all' || f.exactCount
        ? new Set(pitches.map((p) => p.pa_id))
        : null;

    const plateAppearances = state.raw.plateAppearances.filter((pa) => {
      if (allowedGameIds && !allowedGameIds.has(pa.game_id)) return false;
      if (f.gameId !== 'all' && pa.game_id !== f.gameId) return false;
      if (f.pitcher !== 'all' && pa.pitcher !== f.pitcher) return false;
      if (f.batter !== 'all' && pa.batter !== f.batter) return false;
      if (!matchInning(pa.inning, f.inning)) return false;
      if (allowedPaIds && !allowedPaIds.has(pa.pa_id)) return false;
      return true;
    });

    return { games, plateAppearances, pitches };
  }

  function renderAll() {
    const filtered = getFilteredData();
    const analytics = window.GCParser.computeAnalytics(
      filtered.games,
      filtered.plateAppearances,
      filtered.pitches
    );

    const chip = $('active-count-chip');
    if (state.filters.exactCount) {
      chip.textContent = `Count: ${state.filters.exactCount} ×`;
      chip.classList.remove('hidden');
    } else {
      chip.classList.add('hidden');
    }

    renderKPIs(analytics.kpis);
    renderInningChart(analytics.byInning);
    renderCountMatrix(analytics.countMatrix);
    renderPitchMix(analytics.pitchOutcomes, analytics.kpis.totalPitches);
    renderPitcherTable(analytics.pitchers);
    renderSprayDiamond(analytics.sprayZones, analytics.trajectoryMix);
    renderBatterTable(analytics.batters);
    renderPbpFeed(filtered.plateAppearances, filtered.pitches);
  }

  function renderKPIs(k) {
    $('kpi-pitches').textContent = String(k.totalPitches);
    $('kpi-pitches-sub').textContent = `${k.totalStrikes} Strikes • ${k.totalBalls} Balls`;

    $('kpi-strike-pct').textContent = fmtPct(k.strikePct);
    $('kpi-fp-strike').textContent = `1st-Pitch Strike: ${fmtPct(k.fpStrikePct)}`;

    $('kpi-whiff-pct').textContent = fmtPct(k.whiffPct);
    $('kpi-csw-pct').textContent = `CSW: ${fmtPct(k.cswPct)}`;

    $('kpi-ppa').textContent = k.pitchesPerPA.toFixed(2);
    $('kpi-velo').textContent = k.avgVelo
      ? `Avg ${k.avgVelo.toFixed(1)} • Max ${k.maxVelo.toFixed(0)} mph`
      : 'Velocity not logged';

    $('kpi-ops').textContent = fmtAvg(k.teamOPS);
    $('kpi-slash').textContent = `${fmtAvg(k.teamAVG)} / ${fmtAvg(k.teamOBP)} / ${fmtAvg(k.teamSLG)}`;

    $('kpi-qab').textContent = fmtPct(k.qabPct);
    $('kpi-kbb').textContent = `${k.teamK} K • ${k.teamBB} BB`;
  }

  function renderInningChart(byInning) {
    const el = $('chart-inning');
    if (!byInning.length) {
      el.innerHTML = '<div class="empty-msg">No pitch data for current filter.</div>';
      return;
    }

    const W = 540;
    const H = 225;
    const pad = { top: 20, right: 42, bottom: 32, left: 36 };
    const plotW = W - pad.left - pad.right;
    const plotH = H - pad.top - pad.bottom;

    const maxP = Math.max(10, ...byInning.map((d) => d.pitches));
    const slotW = plotW / byInning.length;
    const barW = Math.min(38, slotW * 0.56);

    let barsSvg = '';
    const linePoints = [];

    byInning.forEach((d, idx) => {
      const cx = pad.left + slotW * idx + slotW / 2;
      const totalH = (d.pitches / maxP) * plotH;
      const strikeH = (d.strikes / maxP) * plotH;
      const ballH = totalH - strikeH;

      const yBall = pad.top + plotH - totalH;
      const yStrike = pad.top + plotH - strikeH;
      const strPct = d.pitches ? (d.strikes / d.pitches) * 100 : 0;
      const ly = pad.top + plotH - (strPct / 100) * plotH;
      linePoints.push(`${cx.toFixed(1)},${ly.toFixed(1)}`);

      barsSvg += `
        <g>
          <rect x="${(cx - barW / 2).toFixed(1)}" y="${yStrike.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(0, strikeH).toFixed(1)}" rx="3" fill="var(--primary)" opacity="0.9">
            <title>Inning ${d.inning}: ${d.strikes} strikes / ${d.pitches} pitches (${strPct.toFixed(1)}%)</title>
          </rect>
          <rect x="${(cx - barW / 2).toFixed(1)}" y="${yBall.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(0, ballH).toFixed(1)}" rx="3" fill="var(--amber)" opacity="0.72">
            <title>Inning ${d.inning}: ${d.balls} balls</title>
          </rect>
          <text x="${cx.toFixed(1)}" y="${H - 10}" text-anchor="middle" font-size="11.5" fill="var(--muted)">Inn ${d.inning}</text>
          <text x="${cx.toFixed(1)}" y="${(yBall - 5).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="700" fill="var(--text)">${d.pitches}</text>
        </g>
      `;
    });

    const lineSvg =
      linePoints.length > 1
        ? `<polyline points="${linePoints.join(' ')}" fill="none" stroke="var(--accent)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" />`
        : '';

    const dotsSvg = linePoints
      .map((pt, i) => {
        const [x, y] = pt.split(',');
        const d = byInning[i];
        const pct = d.pitches ? ((d.strikes / d.pitches) * 100).toFixed(0) : '0';
        return `<circle cx="${x}" cy="${y}" r="4" fill="var(--accent)" stroke="var(--surface)" stroke-width="1.5"><title>Inning ${d.inning} Strike %: ${pct}%</title></circle>`;
      })
      .join('');

    el.innerHTML = `
      <svg viewBox="0 0 ${W} ${H}" width="100%" style="max-height:240px;">
        <line x1="${pad.left}" y1="${pad.top + plotH}" x2="${W - pad.right}" y2="${pad.top + plotH}" stroke="var(--border)" />
        <line x1="${pad.left}" y1="${pad.top}" x2="${W - pad.right}" y2="${pad.top}" stroke="var(--border)" stroke-dasharray="3 3" opacity="0.6" />
        <line x1="${pad.left}" y1="${pad.top + plotH / 2}" x2="${W - pad.right}" y2="${pad.top + plotH / 2}" stroke="var(--border)" stroke-dasharray="3 3" opacity="0.6" />
        <text x="${pad.left - 6}" y="${pad.top + 4}" text-anchor="end" font-size="10.5" fill="var(--muted)">${maxP}</text>
        <text x="${pad.left - 6}" y="${pad.top + plotH / 2 + 4}" text-anchor="end" font-size="10.5" fill="var(--muted)">${Math.round(maxP / 2)}</text>
        <text x="${W - pad.right + 6}" y="${pad.top + 4}" text-anchor="start" font-size="10.5" fill="var(--accent)">100%</text>
        <text x="${W - pad.right + 6}" y="${pad.top + plotH / 2 + 4}" text-anchor="start" font-size="10.5" fill="var(--accent)">50%</text>
        ${barsSvg}
        ${lineSvg}
        ${dotsSvg}
      </svg>
    `;
  }

  function renderCountMatrix(matrix) {
    const el = $('count-matrix');
    let html = '<div></div><div class="matrix-hdr">0 Strikes</div><div class="matrix-hdr">1 Strike</div><div class="matrix-hdr">2 Strikes</div>';

    for (let b = 0; b <= 3; b++) {
      html += `<div class="matrix-hdr">${b}B</div>`;
      for (let s = 0; s <= 2; s++) {
        const key = `${b}-${s}`;
        const cell = matrix[key] || { pitches: 0, strikesThrown: 0 };
        const pct = cell.pitches ? (cell.strikesThrown / cell.pitches) * 100 : 0;
        const alpha = cell.pitches ? (0.08 + (pct / 100) * 0.28).toFixed(2) : '0.02';
        const bg = cell.pitches ? `rgba(20, 83, 60, ${alpha})` : 'var(--bg)';
        const isSel = state.filters.exactCount === key;
        html += `
          <button type="button" class="matrix-cell ${isSel ? 'selected' : ''}" data-count="${key}" style="background:${bg};">
            <span class="matrix-count">${key}</span>
            <span class="matrix-val">${cell.pitches ? pct.toFixed(0) + '%' : '—'}</span>
            <span class="matrix-n">${cell.pitches}p</span>
          </button>
        `;
      }
    }

    el.innerHTML = html;
    el.querySelectorAll('.matrix-cell').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.count;
        state.filters.exactCount = state.filters.exactCount === key ? null : key;
        renderAll();
      });
    });
  }

  function renderPitchMix(outcomes, total) {
    const el = $('pitch-mix-bar');
    const items = [
      { key: 'Called Strike', color: 'var(--primary)' },
      { key: 'Swinging Strike', color: 'var(--accent)' },
      { key: 'Foul', color: 'var(--slate)' },
      { key: 'In Play', color: 'var(--teal)' },
      { key: 'Ball', color: 'var(--amber)' }
    ];

    if (!total) {
      el.innerHTML = '<div class="empty-msg">No pitches match the current filters.</div>';
      return;
    }

    const segs = items
      .map((it) => {
        const count = outcomes[it.key] || 0;
        const pct = (count / total) * 100;
        return `<div class="pitch-mix-seg" style="width:${pct.toFixed(2)}%;background:${it.color};" title="${it.key}: ${count} (${pct.toFixed(1)}%)"></div>`;
      })
      .join('');

    const legend = items
      .map((it) => {
        const count = outcomes[it.key] || 0;
        const pct = (count / total) * 100;
        return `<span class="mix-item"><i class="mix-swatch" style="background:${it.color}"></i><strong>${it.key}</strong> ${count} (${pct.toFixed(1)}%)</span>`;
      })
      .join('');

    el.innerHTML = `<div class="pitch-mix-bar">${segs}</div><div class="pitch-mix-legend">${legend}</div>`;
  }

  function renderPitcherTable(pitchers) {
    const tbody = $('pitcher-tbody');
    if (!pitchers.length) {
      tbody.innerHTML = '<tr><td colspan="13" class="empty-msg">No pitching data available.</td></tr>';
      return;
    }

    tbody.innerHTML = pitchers
      .map((p) => {
        const selected = state.filters.pitcher === p.pitcher;
        const velo = p.avgVelo ? `${p.avgVelo.toFixed(1)} / ${p.maxVelo.toFixed(0)}` : '—';
        return `
          <tr class="${selected ? 'selected-row' : ''}" data-pitcher="${esc(p.pitcher)}">
            <td><strong>${esc(p.pitcher)}</strong></td>
            <td class="num">${p.games}</td>
            <td class="num">${p.bf}</td>
            <td class="num"><strong>${p.pitches}</strong></td>
            <td class="num">${fmtPct(p.strikePct)}</td>
            <td class="num">${fmtPct(p.fpStrikePct)}</td>
            <td class="num">${fmtPct(p.whiffPct)}</td>
            <td class="num">${fmtPct(p.cswPct)}</td>
            <td class="num">${p.k}</td>
            <td class="num">${p.bb}</td>
            <td class="num">${p.h}</td>
            <td class="num">${p.pitchesPerPA.toFixed(2)}</td>
            <td class="num">${velo}</td>
          </tr>
        `;
      })
      .join('');

    tbody.querySelectorAll('tr[data-pitcher]').forEach((row) => {
      row.addEventListener('click', () => {
        const name = row.dataset.pitcher;
        state.filters.pitcher = state.filters.pitcher === name ? 'all' : name;
        $('filter-pitcher').value = state.filters.pitcher;
        renderAll();
      });
    });
  }

  function renderSprayDiamond(sprayZones, traj) {
    const coords = {
      LF: [88, 92],
      LCF: [130, 62],
      CF: [180, 48],
      RCF: [230, 62],
      RF: [272, 92],
      '3B': [126, 165],
      SS: [148, 140],
      '2B': [212, 140],
      '1B': [234, 165],
      P: [180, 178],
      C: [180, 232]
    };

    const maxTotal = Math.max(1, ...Object.values(sprayZones).map((z) => z.total));

    const bubbles = Object.entries(coords)
      .map(([zone, [x, y]]) => {
        const z = sprayZones[zone];
        if (!z || !z.total) {
          return `<g opacity="0.45"><circle cx="${x}" cy="${y}" r="11" fill="var(--surface)" stroke="var(--border)" /><text x="${x}" y="${y + 3.5}" text-anchor="middle" font-size="9.5" fill="var(--muted)">${zone}</text></g>`;
        }
        const r = 13 + (z.total / maxTotal) * 13;
        const fill = z.hits >= z.outs ? 'var(--primary)' : 'var(--accent)';
        return `
          <g>
            <circle cx="${x}" cy="${y}" r="${r.toFixed(1)}" fill="${fill}" opacity="0.86" stroke="#fff" stroke-width="1.5">
              <title>${zone}: ${z.total} BIP (${z.hits} Hits, ${z.outs} Outs, ${z.xbh} XBH)</title>
            </circle>
            <text x="${x}" y="${y - 1}" text-anchor="middle" font-size="10" font-weight="800" fill="#fff">${zone}</text>
            <text x="${x}" y="${y + 10}" text-anchor="middle" font-size="9.5" fill="#fff">${z.hits}/${z.total}</text>
          </g>
        `;
      })
      .join('');

    $('spray-diamond').innerHTML = `
      <svg viewBox="0 0 360 262" width="100%" style="max-width:390px;">
        <!-- Outfield Grass Arc -->
        <path d="M 180 242 L 32 94 A 210 210 0 0 1 328 94 Z" fill="var(--primary-soft)" stroke="var(--border)" stroke-width="1.5" />
        <!-- Infield Dirt Diamond -->
        <polygon points="180,122 240,182 180,242 120,182" fill="var(--amber-soft)" stroke="var(--border)" stroke-width="1.4" />
        <!-- Bases -->
        <rect x="176" y="118" width="8" height="8" transform="rotate(45 180 122)" fill="#fff" stroke="var(--muted)" />
        <rect x="236" y="178" width="8" height="8" transform="rotate(45 240 182)" fill="#fff" stroke="var(--muted)" />
        <rect x="116" y="178" width="8" height="8" transform="rotate(45 120 182)" fill="#fff" stroke="var(--muted)" />
        <polygon points="180,246 175,241 175,236 185,236 185,241" fill="#fff" stroke="var(--muted)" />
        ${bubbles}
      </svg>
    `;

    const totalTraj = (traj.GB || 0) + (traj.LD || 0) + (traj.FB || 0) + (traj.PU || 0);
    const pct = (n) => (totalTraj ? `${((n / totalTraj) * 100).toFixed(0)}%` : '0%');
    $('trajectory-strip').innerHTML = `
      <div class="traj-pill"><strong>${traj.LD || 0}</strong><span>Line Drive (${pct(traj.LD || 0)})</span></div>
      <div class="traj-pill"><strong>${traj.GB || 0}</strong><span>Ground Ball (${pct(traj.GB || 0)})</span></div>
      <div class="traj-pill"><strong>${traj.FB || 0}</strong><span>Fly Ball (${pct(traj.FB || 0)})</span></div>
      <div class="traj-pill"><strong>${traj.PU || 0}</strong><span>Pop Up (${pct(traj.PU || 0)})</span></div>
    `;
  }

  function renderBatterTable(batters) {
    const tbody = $('batter-tbody');
    if (!batters.length) {
      tbody.innerHTML = '<tr><td colspan="15" class="empty-msg">No batting data available.</td></tr>';
      return;
    }

    tbody.innerHTML = batters
      .map((b) => {
        const selected = state.filters.batter === b.batter;
        return `
          <tr class="${selected ? 'selected-row' : ''}" data-batter="${esc(b.batter)}">
            <td><strong>${esc(b.batter)}</strong></td>
            <td class="num">${b.pa}</td>
            <td class="num">${b.ab}</td>
            <td class="num">${b.h}</td>
            <td class="num">${b.b2}</td>
            <td class="num">${b.b3}</td>
            <td class="num">${b.hr}</td>
            <td class="num">${b.bb}</td>
            <td class="num">${b.k}</td>
            <td class="num">${b.rbi}</td>
            <td class="num">${fmtAvg(b.avg)}</td>
            <td class="num">${fmtAvg(b.obp)}</td>
            <td class="num"><strong>${fmtAvg(b.ops)}</strong></td>
            <td class="num">${b.pitchesPerPA.toFixed(2)}</td>
            <td class="num">${fmtPct(b.qabPct)}</td>
          </tr>
        `;
      })
      .join('');

    tbody.querySelectorAll('tr[data-batter]').forEach((row) => {
      row.addEventListener('click', () => {
        const name = row.dataset.batter;
        state.filters.batter = state.filters.batter === name ? 'all' : name;
        $('filter-batter').value = state.filters.batter;
        renderAll();
      });
    });
  }

  function pitchDotClass(p) {
    if (p.is_in_play) return 'dot-ip';
    if (p.is_whiff) return 'dot-ss';
    if (p.is_foul) return 'dot-foul';
    if (p.is_strike) return 'dot-cs';
    return 'dot-ball';
  }

  function renderPbpFeed(pas, pitches) {
    const feed = $('pbp-feed');
    const q = (state.filters.search || '').trim().toLowerCase();

    const pitchesByPa = {};
    for (const p of pitches) {
      if (!pitchesByPa[p.pa_id]) pitchesByPa[p.pa_id] = [];
      pitchesByPa[p.pa_id].push(p);
    }

    const filteredPas = pas.filter((pa) => {
      if (!q) return true;
      const hay = `${pa.batter} ${pa.pitcher} ${pa.outcome} ${pa.description} ${pa.batting_team}`.toLowerCase();
      return hay.includes(q);
    });

    $('pbp-count-label').textContent = `Showing ${filteredPas.length} plate appearance(s)`;

    if (!filteredPas.length) {
      feed.innerHTML = '<div class="empty-msg">No plate appearances match the current filters.</div>';
      return;
    }

    let html = '';
    let lastGroup = '';

    for (const pa of filteredPas) {
      const groupKey = `${pa.game_id}|${pa.inning}|${pa.half}`;
      if (groupKey !== lastGroup) {
        lastGroup = groupKey;
        html += `<div class="inning-banner">${esc(pa.half)} ${pa.inning} &bull; ${esc(pa.batting_team)} Batting (${esc(pa.game_date)})</div>`;
      }

      const seq = pitchesByPa[pa.pa_id] || [];
      const cat = pa.outcome_category;
      const badgeCls = ['1B', '2B', '3B', 'HR'].includes(cat)
        ? 'badge-hit'
        : cat === 'K'
          ? 'badge-k'
          : cat === 'BB' || cat === 'HBP'
            ? 'badge-bb'
            : '';

      const seqHtml = seq
        .map((p) => {
          const extra = [p.pitch_type, p.velocity_mph ? `${p.velocity_mph} mph` : ''].filter(Boolean).join(' ');
          return `
            <span class="pitch-chip" title="${esc(p.description)} (Count before: ${esc(p.count_before)})">
              <i class="dot ${pitchDotClass(p)}"></i>
              <strong>#${p.pitch_in_pa}</strong> ${esc(p.count_before)} ${esc(p.pitch_result)}${extra ? ` · ${esc(extra)}` : ''}
            </span>
          `;
        })
        .join('');

      html += `
        <article class="pa-row">
          <div class="pa-top">
            <div class="pa-matchup">${esc(pa.batter)} <span>vs. ${esc(pa.pitcher)}</span></div>
            <div class="pa-badges">
              <span class="badge ${badgeCls}">${esc(pa.outcome)}</span>
              ${pa.rbi > 0 ? `<span class="badge badge-hit">${pa.rbi} RBI</span>` : ''}
              <span class="badge">${pa.pitches_in_pa}P</span>
              <span class="badge">${pa.outs_before} Out${pa.outs_before === 1 ? '' : 's'}</span>
              <span class="badge">Score ${pa.score_away}-${pa.score_home}</span>
            </div>
          </div>
          <p class="pa-desc">${esc(pa.description)}</p>
          ${seqHtml ? `<div class="pitch-seq">${seqHtml}</div>` : ''}
        </article>
      `;
    }

    feed.innerHTML = html;
  }

  function downloadCSV(filename, rows) {
    if (!rows || !rows.length) return;
    const csv = window.GCParser.toCSV(rows);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  // Wire UI Events
  document.querySelectorAll('.view-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      const target = tab.dataset.view;
      document.querySelectorAll('.view-tab').forEach((t) => {
        t.classList.toggle('active', t === tab);
        t.setAttribute('aria-selected', String(t === tab));
      });
      document.querySelectorAll('.view-panel').forEach((p) => {
        p.classList.toggle('active', p.id === `view-${target}`);
      });
    });
  });

  $('src-sample').addEventListener('click', loadSampleData);
  $('src-extension').addEventListener('click', loadExtensionData);
  $('src-sheets').addEventListener('click', () => {
    if (isExtensionEnv || state.sheetsConfig.appsScriptUrl) {
      pullFromGoogleSheets();
    } else {
      document.querySelector('.view-tab[data-view="sync"]').click();
      showBanner('sync-status-msg', 'Open this dashboard from the Chrome Extension for zero-public-URL Private OAuth (drive.file) sync.', false);
    }
  });

  $('btn-refresh-sheets').addEventListener('click', () => pullFromGoogleSheets());
  $('btn-connect-sheets').addEventListener('click', () =>
    pullFromGoogleSheets($('sync-url').value, $('sync-token').value)
  );
  $('btn-push-current-to-sheet').addEventListener('click', async () => {
    if (isExtensionEnv && !$('sync-url').value.trim()) {
      showBanner('sync-status-msg', 'Pushing games privately via OAuth (drive.file)...', true);
      try {
        const res = await sendExtMessage({ type: 'GC_SYNC_ALL_GAMES' });
        if (!res || !res.ok) {
          showBanner('sync-status-msg', (res && res.error) || 'Push failed. Sign in on the Private Sync tab first.', false);
        } else {
          showBanner('sync-status-msg', `Synced ${res.succeeded}/${res.total} game(s) privately to your Google Sheet!`, true);
        }
      } catch (err) {
        showBanner('sync-status-msg', err && err.message ? err.message : String(err), false);
      }
      return;
    }
    pushActiveGamesToSheets();
  });

  const teamSel = $('filter-team');
  if (teamSel) {
    teamSel.addEventListener('change', (e) => {
      state.filters.teamName = e.target.value;
      renderAll();
    });
  }
  const seasonSel = $('filter-season');
  if (seasonSel) {
    seasonSel.addEventListener('change', (e) => {
      state.filters.seasonYear = e.target.value;
      renderAll();
    });
  }
  const gtSel = $('filter-game-type');
  if (gtSel) {
    gtSel.addEventListener('change', (e) => {
      state.filters.gameType = e.target.value;
      renderAll();
    });
  }
  $('filter-game').addEventListener('change', (e) => {
    state.filters.gameId = e.target.value;
    renderAll();
  });
  $('filter-pitcher').addEventListener('change', (e) => {
    state.filters.pitcher = e.target.value;
    renderAll();
  });
  $('filter-batter').addEventListener('change', (e) => {
    state.filters.batter = e.target.value;
    renderAll();
  });
  $('filter-inning').addEventListener('change', (e) => {
    state.filters.inning = e.target.value;
    renderAll();
  });
  $('filter-count').addEventListener('change', (e) => {
    state.filters.countSituation = e.target.value;
    state.filters.exactCount = null;
    renderAll();
  });

  $('active-count-chip').addEventListener('click', () => {
    state.filters.exactCount = null;
    renderAll();
  });

  $('btn-reset-filters').addEventListener('click', () => {
    state.filters = {
      teamName: 'all',
      seasonYear: 'all',
      gameType: 'all',
      gameId: 'all',
      pitcher: 'all',
      batter: 'all',
      inning: 'all',
      countSituation: 'all',
      exactCount: null,
      search: ''
    };
    if ($('filter-team')) $('filter-team').value = 'all';
    if ($('filter-season')) $('filter-season').value = 'all';
    if ($('filter-game-type')) $('filter-game-type').value = 'all';
    $('filter-game').value = 'all';
    $('filter-pitcher').value = 'all';
    $('filter-batter').value = 'all';
    $('filter-inning').value = 'all';
    $('filter-count').value = 'all';
    $('pbp-search').value = '';
    renderAll();
  });

  $('pbp-search').addEventListener('input', (e) => {
    state.filters.search = e.target.value;
    const filtered = getFilteredData();
    renderPbpFeed(filtered.plateAppearances, filtered.pitches);
  });

  $('btn-export-pitches').addEventListener('click', () => {
    const f = getFilteredData();
    downloadCSV(`gamechanger-pitches-${new Date().toISOString().slice(0, 10)}.csv`, f.pitches);
  });

  $('btn-export-pa-csv').addEventListener('click', () => {
    const f = getFilteredData();
    downloadCSV(`gamechanger-plate-appearances-${new Date().toISOString().slice(0, 10)}.csv`, f.plateAppearances);
  });

  $('btn-parse-import').addEventListener('click', () => {
    const text = $('imp-text').value.trim();
    if (!text) {
      showBanner('import-status-msg', 'Paste GameChanger play-by-play text first.', false);
      return;
    }
    const parsed = window.GCParser.parsePlayByPlayText(text, {
      away_team: $('imp-away').value.trim() || 'Away Team',
      home_team: $('imp-home').value.trim() || 'Home Team',
      source: 'dashboard-paste'
    });
    if (!parsed.plateAppearances.length) {
      showBanner('import-status-msg', 'Could not parse any plate appearances from the pasted text.', false);
      return;
    }
    const merged = {
      games: [...state.raw.games, parsed.game],
      plateAppearances: [...state.raw.plateAppearances, ...parsed.plateAppearances],
      pitches: [...state.raw.pitches, ...parsed.pitches]
    };
    setDataset(
      merged,
      state.source,
      `Active Dataset (${merged.games.length} Games • ${merged.pitches.length} Pitches)`
    );
    $('imp-text').value = '';
    showBanner(
      'import-status-msg',
      `Added ${parsed.game.away_team} vs ${parsed.game.home_team}: ${parsed.plateAppearances.length} PA / ${parsed.pitches.length} pitches.`,
      true
    );
  });

  $('imp-file').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const json = JSON.parse(String(reader.result || '{}'));
        if (json.payloads && Array.isArray(json.payloads)) {
          const parsed = window.GCParser.parseGameChangerPayloads(json.payloads, { source_url: json.url || '' });
          if (parsed.game) {
            setDataset(
              { games: [parsed.game], plateAppearances: parsed.plateAppearances, pitches: parsed.pitches },
              'custom',
              `Imported Raw GC Capture (${parsed.pitches.length} Pitches)`
            );
            showBanner('import-status-msg', `Parsed ${parsed.plateAppearances.length} PA / ${parsed.pitches.length} pitches from raw JSON.`, true);
            return;
          }
        }
        if (json.games && json.pitches) {
          setDataset(json, 'custom', `Imported JSON (${json.games.length} Games • ${json.pitches.length} Pitches)`);
          showBanner('import-status-msg', `Loaded ${json.games.length} game(s) from JSON.`, true);
          return;
        }
        showBanner('import-status-msg', 'JSON format not recognized. Export from the extension or Apps Script.', false);
      } catch (err) {
        showBanner('import-status-msg', `Invalid JSON file: ${err.message}`, false);
      }
    };
    reader.readAsText(file);
  });

  $('btn-theme').addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
  });

  function renderAppVersion() {
    try {
      const version = extApi && extApi.runtime && typeof extApi.runtime.getManifest === 'function'
        ? extApi.runtime.getManifest().version
        : '';
      if (!version) return;
      const badge = $('app-version');
      if (badge) badge.textContent = `v${version}`;
      document.title = `GameChanger Pitch & Play Lab v${version}`;
    } catch (_) {}
  }

  // Init
  renderAppVersion();
  loadSavedSheetsConfig();
  if (isExtensionEnv) {
    $('src-extension').classList.remove('hidden');
    loadExtensionData();
  } else {
    loadSampleData();
  }
})();
