/**
 * Direct Google Sheets API v4 Client with Least-Privilege OAuth 2.0 (drive.file)
 *
 * Security model:
 *  - Uses ONLY the non-sensitive `https://www.googleapis.com/auth/drive.file` scope.
 *    Google strictly restricts access to the specific spreadsheet created by this
 *    extension — it CANNOT read, list, or edit any other file in your Google Drive.
 *  - Zero public Web App URLs (no Apps Script "Anyone" deployment).
 *  - Short-lived OAuth access token is kept only in chrome.storage.session
 *    (memory-only, automatically cleared when Chrome closes) and can be revoked
 *    with one click.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.GCSheetsOAuth = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SCOPE = 'https://www.googleapis.com/auth/drive.file';
  const SHEETS_API = 'https://sheets.googleapis.com/v4/spreadsheets';
  const SESSION_TOKEN_KEY = 'gc_google_oauth_session_v1';

  const TABS = {
    DASHBOARD: 'Sheet_Dashboard',
    GAMES: 'Games',
    PA: 'Plate_Appearances',
    PITCHES: 'Pitches',
    BOX_SCORE: 'Box_Score_Stats',
    PITCHERS: 'Pitcher_Summary',
    BATTERS: 'Batter_Summary'
  };

  const HEADERS = {
    [TABS.GAMES]: [
      'game_id', 'team_name', 'season_year', 'game_date', 'game_type', 'is_scrimmage',
      'away_team', 'home_team', 'away_score', 'home_score', 'innings',
      'total_pa', 'total_pitches', 'source', 'synced_at', 'source_url'
    ],
    [TABS.PA]: [
      'pa_id', 'game_id', 'team_name', 'season_year', 'game_date', 'inning', 'half', 'pa_index',
      'batting_team', 'fielding_team', 'batter', 'pitcher',
      'outs_before', 'outs_after', 'runners_before', 'score_away', 'score_home',
      'pitches_in_pa', 'balls', 'strikes', 'first_pitch_result',
      'outcome', 'outcome_category', 'rbi', 'runs_scored',
      'batted_ball_type', 'hit_location', 'description'
    ],
    [TABS.PITCHES]: [
      'pitch_id', 'pa_id', 'game_id', 'team_name', 'season_year', 'game_date', 'inning', 'half',
      'pitch_in_game', 'pitch_in_pa', 'batter', 'pitcher',
      'balls_before', 'strikes_before', 'count_before', 'outs_before',
      'pitch_result', 'is_strike', 'is_ball', 'is_swing', 'is_whiff',
      'is_foul', 'is_in_play', 'pitch_type', 'velocity_mph', 'description'
    ],
    [TABS.BOX_SCORE]: [
      'game_id', 'team_name', 'season_year', 'game_date', 'game_type', 'team', 'stat_group', 'player',
      'pa', 'ab', 'r', 'h', 'rbi', 'bb', 'so', 'ip', 'er',
      'pitches', 'strikes', 'extra_json'
    ],
    [TABS.PITCHERS]: [
      'Team', 'Season-Year', 'Pitcher', 'Games', 'BF', 'Pitches', 'Strikes', 'Balls', 'Strike %',
      '1st-Pitch Strike %', 'Whiff %', 'CSW %', 'K', 'BB', 'H', 'HR',
      'Pitches/PA', 'Avg Velo (mph)', 'Max Velo (mph)'
    ],
    [TABS.BATTERS]: [
      'Team', 'Season-Year', 'Batter', 'Batting Team', 'Games', 'PA', 'AB', 'H', '1B', '2B', '3B', 'HR',
      'BB', 'HBP', 'K', 'RBI', 'AVG', 'OBP', 'SLG', 'OPS', 'Pitches/PA', 'QAB %'
    ]
  };

  const extApi = typeof browser !== 'undefined' ? browser : (typeof chrome !== 'undefined' ? chrome : null);
  let memoryTokenFallback = null;

  function randomNonce() {
    const arr = new Uint8Array(16);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      crypto.getRandomValues(arr);
    } else {
      for (let i = 0; i < arr.length; i++) arr[i] = Math.floor(Math.random() * 256);
    }
    return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  function getRedirectUri() {
    if (extApi && extApi.identity && extApi.identity.getRedirectURL) {
      return extApi.identity.getRedirectURL('oauth2');
    }
    return '';
  }

  async function getSessionToken() {
    if (extApi && extApi.storage && extApi.storage.session) {
      const res = await extApi.storage.session.get(SESSION_TOKEN_KEY);
      const tok = res && res[SESSION_TOKEN_KEY];
      if (!tok || !tok.accessToken) return null;
      if (Date.now() >= Number(tok.expiresAt || 0) - 60000) {
        await extApi.storage.session.remove(SESSION_TOKEN_KEY);
        return null;
      }
      return tok.accessToken;
    }
    if (memoryTokenFallback && Date.now() < memoryTokenFallback.expiresAt - 60000) {
      return memoryTokenFallback.accessToken;
    }
    return null;
  }

  async function saveSessionToken(accessToken, expiresInSeconds) {
    const ttlMs = Math.max(300, Number(expiresInSeconds || 3600)) * 1000;
    const record = { accessToken, expiresAt: Date.now() + ttlMs };
    memoryTokenFallback = record;
    if (extApi && extApi.storage && extApi.storage.session) {
      await extApi.storage.session.set({ [SESSION_TOKEN_KEY]: record });
    }
  }

  async function clearSessionToken() {
    memoryTokenFallback = null;
    if (extApi && extApi.storage && extApi.storage.session) {
      await extApi.storage.session.remove(SESSION_TOKEN_KEY);
    }
  }

  async function launchOAuthPopup(url, interactive) {
    if (!extApi || !extApi.identity || !extApi.identity.launchWebAuthFlow) {
      throw new Error('Browser identity API is unavailable.');
    }
    // Firefox's browser.identity.launchWebAuthFlow returns a Promise directly
    if (typeof browser !== 'undefined' && browser.identity && browser.identity.launchWebAuthFlow) {
      return browser.identity.launchWebAuthFlow({
        url,
        interactive: Boolean(interactive)
      });
    }
    // Chromium callback style
    return new Promise((resolve, reject) => {
      chrome.identity.launchWebAuthFlow(
        { url, interactive: Boolean(interactive) },
        (responseUrl) => {
          if (chrome.runtime.lastError || !responseUrl) {
            reject(new Error((chrome.runtime.lastError && chrome.runtime.lastError.message) || 'Google sign-in was cancelled.'));
            return;
          }
          resolve(responseUrl);
        }
      );
    });
  }

  /**
   * Launch the browser's built-in OAuth 2.0 flow requesting ONLY the `drive.file` scope.
   */
  async function signIn(clientId, interactive = true) {
    const cid = String(clientId || '').trim();
    if (!cid) {
      throw new Error('Enter your personal Google OAuth Client ID first.');
    }

    const existing = await getSessionToken();
    if (existing) return existing;

    const redirectUri = getRedirectUri();
    const state = randomNonce();

    const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authUrl.searchParams.set('client_id', cid);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('response_type', 'token');
    authUrl.searchParams.set('scope', SCOPE);
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('include_granted_scopes', 'true');
    if (interactive) {
      authUrl.searchParams.set('prompt', 'consent select_account');
    }

    const callbackUrl = await launchOAuthPopup(authUrl.toString(), interactive);

    const hash = new URL(callbackUrl).hash.replace(/^#/, '');
    const params = new URLSearchParams(hash);
    if (params.get('error')) {
      throw new Error(`Google OAuth error: ${params.get('error')}`);
    }
    if (params.get('state') !== state) {
      throw new Error('OAuth state mismatch — aborted for security.');
    }

    const accessToken = params.get('access_token');
    const expiresIn = params.get('expires_in');
    if (!accessToken) {
      throw new Error('No access token returned by Google.');
    }

    await saveSessionToken(accessToken, expiresIn);
    return accessToken;
  }

  async function signOut() {
    const token = await getSessionToken();
    await clearSessionToken();
    if (token) {
      try {
        await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
        });
      } catch (_) {
        // Best-effort token revocation
      }
    }
  }

  async function sheetsFetch(token, url, options) {
    const res = await fetch(url, {
      ...(options || {}),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...((options && options.headers) || {})
      }
    });
    const text = await res.text();
    let json = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch (_) {
      json = { raw: text };
    }
    if (!res.ok) {
      const msg = (json.error && json.error.message) || `Google Sheets API error (HTTP ${res.status})`;
      if (res.status === 401) {
        await clearSessionToken();
      }
      throw new Error(msg);
    }
    return json;
  }

  /**
   * Append a local timestamp (YYYY-MM-DD HH:MM:SS) to a spreadsheet title so every
   * newly created Google Sheet is clearly differentiated in Google Drive.
   */
  function formatTimestampedSheetTitle(baseTitle, dateObj) {
    const base = String(baseTitle || 'GameChanger Pitch & Play Log').trim() || 'GameChanger Pitch & Play Log';
    if (/\(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?\)$/.test(base)) {
      return base;
    }
    const d = dateObj instanceof Date ? dateObj : new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    return `${base} (${stamp})`;
  }

  /**
   * Build the JSON body for creating a dedicated GameChanger spreadsheet with
   * all 7 tabs and frozen header rows.
   */
  function buildSpreadsheetCreateBody(title) {
    const tabOrder = [
      TABS.DASHBOARD,
      TABS.GAMES,
      TABS.PA,
      TABS.PITCHES,
      TABS.BOX_SCORE,
      TABS.PITCHERS,
      TABS.BATTERS
    ];

    return {
      properties: {
        title: title || formatTimestampedSheetTitle('GameChanger Pitch & Play Log')
      },
      sheets: tabOrder.map((name, idx) => ({
        properties: {
          sheetId: idx + 1,
          title: name,
          index: idx,
          gridProperties: {
            frozenRowCount: name === TABS.DASHBOARD ? 0 : 1
          }
        }
      }))
    };
  }

  /**
   * Create a brand-new spreadsheet owned by the user (strictly scoped to drive.file),
   * initialize headers, dashboard KPI formulas, styling, and native Google Sheets charts.
   */
  async function createGameChangerSpreadsheet(token, title) {
    const stampedTitle = formatTimestampedSheetTitle(title);
    const created = await sheetsFetch(token, SHEETS_API, {
      method: 'POST',
      body: JSON.stringify(buildSpreadsheetCreateBody(stampedTitle))
    });

    const spreadsheetId = created.spreadsheetId;
    const spreadsheetUrl = created.spreadsheetUrl;

    // 1. Write headers and Sheet_Dashboard KPI formulas
    const dashboardValues = [
      ['⚾ GameChanger Baseball Play-by-Play & Pitch Dashboard'],
      [''],
      ['Games Synced', 'Plate Appearances', 'Total Pitches', 'Strike %', 'Whiff %', 'Pitches / PA'],
      [
        '=MAX(0, COUNTA(Games!A2:A))',
        '=MAX(0, COUNTA(Plate_Appearances!A2:A))',
        '=MAX(0, COUNTA(Pitches!A2:A))',
        '=IFERROR(COUNTIF(Pitches!R2:R, TRUE) / COUNTA(Pitches!A2:A), 0)',
        '=IFERROR(COUNTIF(Pitches!U2:U, TRUE) / COUNTIF(Pitches!T2:T, TRUE), 0)',
        '=IFERROR(COUNTA(Pitches!A2:A) / COUNTA(Plate_Appearances!A2:A), 0)'
      ],
      [''],
      ['Pitch Result', 'Count'],
      ['Called Strike', '=COUNTIF(Pitches!Q2:Q, "Called Strike")'],
      ['Swinging Strike', '=COUNTIF(Pitches!Q2:Q, "Swinging Strike")'],
      ['Foul', '=COUNTIF(Pitches!Q2:Q, "Foul*")'],
      ['In Play', '=COUNTIF(Pitches!Q2:Q, "In Play")'],
      ['Ball', '=COUNTIF(Pitches!Q2:Q, "Ball") + COUNTIF(Pitches!Q2:Q, "Hit By Pitch")']
    ];

    await sheetsFetch(token, `${SHEETS_API}/${spreadsheetId}/values:batchUpdate`, {
      method: 'POST',
      body: JSON.stringify({
        valueInputOption: 'USER_ENTERED',
        data: [
          { range: `${TABS.DASHBOARD}!A1:F11`, values: dashboardValues },
          { range: `${TABS.GAMES}!A1`, values: [HEADERS[TABS.GAMES]] },
          { range: `${TABS.PA}!A1`, values: [HEADERS[TABS.PA]] },
          { range: `${TABS.PITCHES}!A1`, values: [HEADERS[TABS.PITCHES]] },
          { range: `${TABS.BOX_SCORE}!A1`, values: [HEADERS[TABS.BOX_SCORE]] },
          { range: `${TABS.PITCHERS}!A1`, values: [HEADERS[TABS.PITCHERS]] },
          { range: `${TABS.BATTERS}!A1`, values: [HEADERS[TABS.BATTERS]] }
        ]
      })
    });

    // 2. Apply header styling, number formats, and native Google Sheets charts
    const headerBg = { red: 0.08, green: 0.33, blue: 0.24 };
    const headerFg = { red: 0.98, green: 0.97, blue: 0.96 };

    const styleRequests = [2, 3, 4, 5, 6, 7].map((sheetId) => ({
      repeatCell: {
        range: { sheetId, startRowIndex: 0, endRowIndex: 1 },
        cell: {
          userEnteredFormat: {
            backgroundColor: headerBg,
            textFormat: { foregroundColor: headerFg, bold: true }
          }
        },
        fields: 'userEnteredFormat(backgroundColor,textFormat)'
      }
    }));

    styleRequests.push(
      {
        mergeCells: {
          range: { sheetId: 1, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 6 },
          mergeType: 'MERGE_ALL'
        }
      },
      {
        repeatCell: {
          range: { sheetId: 1, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 6 },
          cell: {
            userEnteredFormat: {
              backgroundColor: headerBg,
              textFormat: { foregroundColor: headerFg, bold: true, fontSize: 13 }
            }
          },
          fields: 'userEnteredFormat(backgroundColor,textFormat)'
        }
      },
      {
        repeatCell: {
          range: { sheetId: 1, startRowIndex: 3, endRowIndex: 4, startColumnIndex: 3, endColumnIndex: 5 },
          cell: { userEnteredFormat: { numberFormat: { type: 'PERCENT', pattern: '0.0%' } } },
          fields: 'userEnteredFormat.numberFormat'
        }
      },
      {
        repeatCell: {
          range: { sheetId: 1, startRowIndex: 3, endRowIndex: 4, startColumnIndex: 5, endColumnIndex: 6 },
          cell: { userEnteredFormat: { numberFormat: { type: 'NUMBER', pattern: '0.00' } } },
          fields: 'userEnteredFormat.numberFormat'
        }
      },
      {
        addChart: {
          chart: {
            spec: {
              title: 'Pitch Outcome Mix',
              pieChart: {
                legendPosition: 'RIGHT_LEGEND',
                pieHole: 0.45,
                domain: {
                  sourceRange: {
                    sources: [{ sheetId: 1, startRowIndex: 5, endRowIndex: 11, startColumnIndex: 0, endColumnIndex: 1 }]
                  }
                },
                series: {
                  sourceRange: {
                    sources: [{ sheetId: 1, startRowIndex: 5, endRowIndex: 11, startColumnIndex: 1, endColumnIndex: 2 }]
                  }
                }
              }
            },
            position: {
              overlayPosition: {
                anchorCell: { sheetId: 1, rowIndex: 5, columnIndex: 3 },
                widthPixels: 440,
                heightPixels: 260
              }
            }
          }
        }
      }
    );

    await sheetsFetch(token, `${SHEETS_API}/${spreadsheetId}:batchUpdate`, {
      method: 'POST',
      body: JSON.stringify({ requests: styleRequests })
    });

    return {
      spreadsheetId,
      spreadsheetUrl,
      title: created.properties && created.properties.title
    };
  }

  /**
   * Convert Sheets API 2D values array (with header row 0) to objects.
   */
  function rowsToObjects(values) {
    if (!Array.isArray(values) || values.length < 2) return [];
    const headers = values[0];
    const out = [];
    for (let i = 1; i < values.length; i++) {
      const row = values[i];
      if (!row || row.every((c) => c === '' || c === null || c === undefined)) continue;
      const obj = {};
      for (let c = 0; c < headers.length; c++) {
        obj[headers[c]] = row[c] !== undefined ? row[c] : '';
      }
      out.push(obj);
    }
    return out;
  }

  /**
   * Idempotently replace rows belonging to `gameId` while preserving all other games,
   * remapping columns by header name so adding new columns never shifts existing rows.
   */
  function mergeRowsByGameId(existingValues, headers, gameId, newRecords) {
    const kept = [];
    if (Array.isArray(existingValues) && existingValues.length > 1) {
      const existingObjs = rowsToObjects(existingValues);
      for (const obj of existingObjs) {
        if (String(obj.game_id || '') !== String(gameId)) {
          kept.push(headers.map((h) => (obj[h] !== undefined && obj[h] !== null ? obj[h] : '')));
        }
      }
    }

    const appended = (newRecords || []).map((rec) =>
      headers.map((h) => (rec[h] === undefined || rec[h] === null ? '' : rec[h]))
    );

    return [headers, ...kept, ...appended];
  }

  function toBool(v) {
    return v === true || String(v).toLowerCase() === 'true';
  }

  function round(n, d) {
    const f = Math.pow(10, d);
    return Math.round(n * f) / f;
  }

  /**
   * Compute Pitcher_Summary and Batter_Summary 2D tables from all PA + Pitch objects,
   * separated by (team_name, season_year) so multi-team / multi-season pulls never collide.
   */
  function computeSummaryTables(pas, pitches, boxScoreStats) {
    const pMap = {};
    const gamesCoveredByPitches = new Set();

    const getPitcherBucket = (teamName, seasonYear, name) => {
      const t = String(teamName || '').trim();
      const s = String(seasonYear || '').trim();
      const key = `${t}|${s}|${name}`;
      return pMap[key] || (pMap[key] = {
        team_name: t, season_year: s, pitcher: name,
        games: new Set(), bf: 0, pitches: 0, strikes: 0, balls: 0, called: 0,
        swings: 0, whiffs: 0, fpTotal: 0, fpStrikes: 0, k: 0, bb: 0, h: 0, hr: 0, velos: []
      });
    };

    for (const p of pitches || []) {
      const name = p.pitcher || 'Unknown Pitcher';
      const m = getPitcherBucket(p.team_name, p.season_year, name);
      m.games.add(p.game_id);
      gamesCoveredByPitches.add(`${p.game_id}|${name.toLowerCase()}`);
      m.pitches += 1;
      if (toBool(p.is_strike)) m.strikes += 1;
      if (toBool(p.is_ball)) m.balls += 1;
      if (p.pitch_result === 'Called Strike') m.called += 1;
      if (toBool(p.is_swing)) m.swings += 1;
      if (toBool(p.is_whiff)) m.whiffs += 1;
      if (Number(p.pitch_in_pa) === 1) {
        m.fpTotal += 1;
        if (toBool(p.is_strike)) m.fpStrikes += 1;
      }
      const v = parseFloat(p.velocity_mph);
      if (!isNaN(v) && v > 0) m.velos.push(v);
    }

    for (const pa of pas || []) {
      const name = pa.pitcher || 'Unknown Pitcher';
      const m = getPitcherBucket(pa.team_name, pa.season_year, name);
      m.games.add(pa.game_id);
      m.bf += 1;
      if (pa.outcome_category === 'K') m.k += 1;
      if (pa.outcome_category === 'BB') m.bb += 1;
      if (['1B', '2B', '3B', 'HR'].includes(pa.outcome_category)) m.h += 1;
      if (pa.outcome_category === 'HR') m.hr += 1;
    }

    // Supplement Pitcher_Summary from Box_Score_Stats for any (game, pitcher) lacking pitch-by-pitch rows
    for (const row of boxScoreStats || []) {
      if (String(row.stat_group || '').toLowerCase() !== 'pitching') continue;
      const name = row.player || 'Unknown Pitcher';
      const key = `${row.game_id}|${name.toLowerCase()}`;
      if (gamesCoveredByPitches.has(key)) continue;
      const pCount = Number(row.pitches || 0);
      const sCount = Number(row.strikes || 0);
      if (!pCount && !Number(row.so || 0) && !Number(row.bb || 0)) continue;
      const m = getPitcherBucket(row.team_name || row.team, row.season_year, name);
      m.games.add(row.game_id);
      m.pitches += pCount;
      m.strikes += sCount;
      m.balls += Math.max(0, pCount - sCount);
      m.k += Number(row.so || 0);
      m.bb += Number(row.bb || 0);
      m.h += Number(row.h || 0);
    }

    const pitcherRows = Object.values(pMap)
      .map((m) => [
        m.team_name, m.season_year, m.pitcher, m.games.size, m.bf, m.pitches, m.strikes, m.balls,
        m.pitches ? round(m.strikes / m.pitches, 3) : 0,
        m.fpTotal ? round(m.fpStrikes / m.fpTotal, 3) : 0,
        m.swings ? round(m.whiffs / m.swings, 3) : 0,
        m.pitches ? round((m.called + m.whiffs) / m.pitches, 3) : 0,
        m.k, m.bb, m.h, m.hr,
        m.bf ? round(m.pitches / m.bf, 2) : 0,
        m.velos.length ? round(m.velos.reduce((a, b) => a + b, 0) / m.velos.length, 1) : '',
        m.velos.length ? round(Math.max(...m.velos), 1) : ''
      ])
      .sort((a, b) => b[5] - a[5]);

    const bMap = {};
    for (const pa of pas || []) {
      const name = pa.batter || 'Unknown Batter';
      const t = String(pa.team_name || '').trim();
      const s = String(pa.season_year || '').trim();
      const key = `${t}|${s}|${name}`;
      const b = bMap[key] || (bMap[key] = {
        team_name: t, season_year: s, batter: name,
        team: pa.batting_team || '', games: new Set(), pa: 0, ab: 0,
        h: 0, b1: 0, b2: 0, b3: 0, hr: 0, bb: 0, hbp: 0, sf: 0, k: 0, rbi: 0, pitches: 0, qab: 0
      });
      b.games.add(pa.game_id);
      b.pa += 1;
      b.pitches += Number(pa.pitches_in_pa || 0);
      b.rbi += Number(pa.rbi || 0);
      const cat = pa.outcome_category;
      if (!['BB', 'HBP', 'SF', 'SH', 'CI'].includes(cat)) b.ab += 1;
      if (['1B', '2B', '3B', 'HR'].includes(cat)) b.h += 1;
      if (cat === '1B') b.b1 += 1;
      if (cat === '2B') b.b2 += 1;
      if (cat === '3B') b.b3 += 1;
      if (cat === 'HR') b.hr += 1;
      if (cat === 'BB') b.bb += 1;
      if (cat === 'HBP') b.hbp += 1;
      if (cat === 'SF') b.sf += 1;
      if (cat === 'K') b.k += 1;
      if (Number(pa.pitches_in_pa || 0) >= 6 || ['2B', '3B', 'HR', 'BB', 'SF', 'SH'].includes(cat) || pa.batted_ball_type === 'LD' || Number(pa.rbi || 0) > 0) {
        b.qab += 1;
      }
    }

    const batterRows = Object.values(bMap)
      .map((b) => {
        const tb = b.b1 + 2 * b.b2 + 3 * b.b3 + 4 * b.hr;
        const avg = b.ab ? b.h / b.ab : 0;
        const obpDen = b.ab + b.bb + b.hbp + b.sf;
        const obp = obpDen ? (b.h + b.bb + b.hbp) / obpDen : 0;
        const slg = b.ab ? tb / b.ab : 0;
        return [
          b.team_name, b.season_year, b.batter, b.team, b.games.size, b.pa, b.ab, b.h, b.b1, b.b2, b.b3, b.hr,
          b.bb, b.hbp, b.k, b.rbi,
          round(avg, 3), round(obp, 3), round(slg, 3), round(obp + slg, 3),
          b.pa ? round(b.pitches / b.pa, 2) : 0,
          b.pa ? round(b.qab / b.pa, 3) : 0
        ];
      })
      .sort((a, b) => b[19] - a[19]);

    return {
      pitcherTable: [HEADERS[TABS.PITCHERS], ...pitcherRows],
      batterTable: [HEADERS[TABS.BATTERS], ...batterRows]
    };
  }

  /**
   * Ensure Box_Score_Stats tab exists on spreadsheets created before v1.3.
   */
  async function ensureBoxScoreTab(token, spreadsheetId, meta) {
    const sheets = (meta && meta.sheets) || [];
    const hasBox = sheets.some((s) => s.properties && s.properties.title === TABS.BOX_SCORE);
    if (hasBox) return;
    await sheetsFetch(token, `${SHEETS_API}/${spreadsheetId}:batchUpdate`, {
      method: 'POST',
      body: JSON.stringify({
        requests: [
          {
            addSheet: {
              properties: {
                title: TABS.BOX_SCORE,
                gridProperties: { frozenRowCount: 1 }
              }
            }
          }
        ]
      })
    });
  }

  /**
   * Read Games, Plate_Appearances, Pitches, and Box_Score_Stats from the private spreadsheet.
   */
  async function readSpreadsheetData(token, spreadsheetId) {
    const meta = await sheetsFetch(
      token,
      `${SHEETS_API}/${spreadsheetId}?fields=properties.title,spreadsheetUrl,sheets.properties.title`
    );
    await ensureBoxScoreTab(token, spreadsheetId, meta);

    const ranges = [
      `${TABS.GAMES}!A:P`,
      `${TABS.PA}!A:AB`,
      `${TABS.PITCHES}!A:Z`,
      `${TABS.BOX_SCORE}!A:T`
    ].map((r) => `ranges=${encodeURIComponent(r)}`).join('&');

    const batch = await sheetsFetch(token, `${SHEETS_API}/${spreadsheetId}/values:batchGet?${ranges}`);
    const vr = batch.valueRanges || [];
    return {
      spreadsheetName: (meta.properties && meta.properties.title) || 'GameChanger Sheet',
      spreadsheetUrl: meta.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${spreadsheetId}`,
      games: rowsToObjects(vr[0] && vr[0].values),
      plateAppearances: rowsToObjects(vr[1] && vr[1].values),
      pitches: rowsToObjects(vr[2] && vr[2].values),
      boxScoreStats: rowsToObjects(vr[3] && vr[3].values),
      rawRanges: vr
    };
  }

  /**
   * Sync a captured game bundle directly to the user's private Google Sheet
   * (idempotent by game_id) and refresh Pitcher_Summary, Batter_Summary & Box_Score_Stats.
   */
  async function syncGameToSpreadsheet(token, spreadsheetId, bundle) {
    const existing = await readSpreadsheetData(token, spreadsheetId);
    const vr = existing.rawRanges || [];

    const gameId = bundle.game.game_id;
    const nextGames = mergeRowsByGameId(vr[0] && vr[0].values, HEADERS[TABS.GAMES], gameId, [bundle.game]);
    const nextPAs = mergeRowsByGameId(vr[1] && vr[1].values, HEADERS[TABS.PA], gameId, bundle.plateAppearances);
    const nextPitches = mergeRowsByGameId(vr[2] && vr[2].values, HEADERS[TABS.PITCHES], gameId, bundle.pitches);
    const nextBox = mergeRowsByGameId(vr[3] && vr[3].values, HEADERS[TABS.BOX_SCORE], gameId, bundle.boxScoreStats || []);

    const summaries = computeSummaryTables(
      rowsToObjects(nextPAs),
      rowsToObjects(nextPitches),
      rowsToObjects(nextBox)
    );

    await sheetsFetch(token, `${SHEETS_API}/${spreadsheetId}/values:batchClear`, {
      method: 'POST',
      body: JSON.stringify({
        ranges: [
          `${TABS.GAMES}!A:P`,
          `${TABS.PA}!A:AB`,
          `${TABS.PITCHES}!A:Z`,
          `${TABS.BOX_SCORE}!A:T`,
          `${TABS.PITCHERS}!A:S`,
          `${TABS.BATTERS}!A:V`
        ]
      })
    });

    await sheetsFetch(token, `${SHEETS_API}/${spreadsheetId}/values:batchUpdate`, {
      method: 'POST',
      body: JSON.stringify({
        valueInputOption: 'USER_ENTERED',
        data: [
          { range: `${TABS.GAMES}!A1`, values: nextGames },
          { range: `${TABS.PA}!A1`, values: nextPAs },
          { range: `${TABS.PITCHES}!A1`, values: nextPitches },
          { range: `${TABS.BOX_SCORE}!A1`, values: nextBox },
          { range: `${TABS.PITCHERS}!A1`, values: summaries.pitcherTable },
          { range: `${TABS.BATTERS}!A1`, values: summaries.batterTable }
        ]
      })
    });

    return {
      ok: true,
      game_id: gameId,
      pa_count: (bundle.plateAppearances || []).length,
      pitch_count: (bundle.pitches || []).length,
      box_score_count: (bundle.boxScoreStats || []).length,
      total_games: nextGames.length - 1
    };
  }

  return {
    SCOPE,
    TABS,
    HEADERS,
    getRedirectUri,
    getSessionToken,
    signIn,
    signOut,
    formatTimestampedSheetTitle,
    buildSpreadsheetCreateBody,
    createGameChangerSpreadsheet,
    rowsToObjects,
    mergeRowsByGameId,
    computeSummaryTables,
    readSpreadsheetData,
    syncGameToSpreadsheet
  };
});
