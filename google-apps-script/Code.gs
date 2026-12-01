/**
 * GameChanger Play-by-Play & Pitch-by-Pitch Google Sheets Sync Backend
 *
 * SETUP:
 * 1. Open a Google Sheet -> Extensions -> Apps Script
 * 2. Paste this entire file into Code.gs and click Save
 * 3. (Optional) Project Settings -> Script Properties -> Add SYNC_TOKEN = your-secret
 * 4. Click Deploy -> New deployment -> Web app
 *      - Execute as: Me
 *      - Who has access: Anyone
 * 5. Copy the Web App URL into the Chrome Extension ("Sheets Sync" tab) and Dashboard.
 * 6. Reload your Google Sheet and use menu: "⚾ GameChanger Sync -> Initialize Tabs & Dashboard"
 */

const SHEETS = {
  DASHBOARD: 'Sheet_Dashboard',
  GAMES: 'Games',
  PA: 'Plate_Appearances',
  PITCHES: 'Pitches',
  PITCHERS: 'Pitcher_Summary',
  BATTERS: 'Batter_Summary'
};

const HEADERS = {
  [SHEETS.GAMES]: [
    'game_id', 'game_date', 'away_team', 'home_team', 'away_score', 'home_score',
    'innings', 'total_pa', 'total_pitches', 'source', 'synced_at', 'source_url'
  ],
  [SHEETS.PA]: [
    'pa_id', 'game_id', 'game_date', 'inning', 'half', 'pa_index',
    'batting_team', 'fielding_team', 'batter', 'pitcher',
    'outs_before', 'outs_after', 'runners_before', 'score_away', 'score_home',
    'pitches_in_pa', 'balls', 'strikes', 'first_pitch_result',
    'outcome', 'outcome_category', 'rbi', 'runs_scored',
    'batted_ball_type', 'hit_location', 'description'
  ],
  [SHEETS.PITCHES]: [
    'pitch_id', 'pa_id', 'game_id', 'game_date', 'inning', 'half',
    'pitch_in_game', 'pitch_in_pa', 'batter', 'pitcher',
    'balls_before', 'strikes_before', 'count_before', 'outs_before',
    'pitch_result', 'is_strike', 'is_ball', 'is_swing', 'is_whiff',
    'is_foul', 'is_in_play', 'pitch_type', 'velocity_mph', 'description'
  ],
  [SHEETS.PITCHERS]: [
    'Pitcher', 'Games', 'BF', 'Pitches', 'Strikes', 'Balls', 'Strike %',
    '1st-Pitch Strike %', 'Whiff %', 'CSW %', 'K', 'BB', 'H', 'HR',
    'Pitches/PA', 'Avg Velo (mph)', 'Max Velo (mph)'
  ],
  [SHEETS.BATTERS]: [
    'Batter', 'Team', 'Games', 'PA', 'AB', 'H', '1B', '2B', '3B', 'HR',
    'BB', 'HBP', 'K', 'RBI', 'AVG', 'OBP', 'SLG', 'OPS', 'Pitches/PA', 'QAB %'
  ]
};

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('⚾ GameChanger Sync')
    .addItem('Initialize / Repair Tabs & Dashboard', 'setupSheetTemplate')
    .addItem('Rebuild Pitcher & Batter Summaries', 'rebuildSummaries')
    .addItem('Show Sync Configuration Info', 'showSyncInfo')
    .addToUi();
}

function showSyncInfo() {
  const props = PropertiesService.getScriptProperties();
  const hasToken = Boolean(props.getProperty('SYNC_TOKEN'));
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  SpreadsheetApp.getUi().alert(
    'GameChanger Sync Status',
    `Spreadsheet: ${ss.getName()}\n` +
    `Shared SYNC_TOKEN configured: ${hasToken ? 'Yes' : 'No (optional)'}\n\n` +
    'To connect the Chrome Extension or Web Dashboard, deploy this script as a Web App (Deploy -> New deployment -> Web app) and paste the /exec URL.',
    SpreadsheetApp.getUi().ButtonSet.OK
  );
}

/**
 * Create all required tabs, format headers, and build the native Sheet_Dashboard.
 */
function setupSheetTemplate() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  const order = [
    SHEETS.DASHBOARD,
    SHEETS.GAMES,
    SHEETS.PA,
    SHEETS.PITCHES,
    SHEETS.PITCHERS,
    SHEETS.BATTERS
  ];

  order.forEach((name) => {
    let sheet = ss.getSheetByName(name);
    if (!sheet) sheet = ss.insertSheet(name);
    if (HEADERS[name]) {
      ensureHeaders(sheet, HEADERS[name]);
    }
  });

  // Put Sheet_Dashboard first
  const dash = ss.getSheetByName(SHEETS.DASHBOARD);
  ss.setActiveSheet(dash);
  ss.moveActiveSheet(1);

  rebuildSummaries();
  buildNativeSheetDashboard(ss);
}

function ensureHeaders(sheet, headers) {
  const firstRow = sheet.getLastRow() >= 1
    ? sheet.getRange(1, 1, 1, headers.length).getValues()[0]
    : [];
  const matches = headers.every((h, i) => firstRow[i] === h);
  if (!matches) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  }
  sheet.setFrozenRows(1);
  sheet.getRange(1, 1, 1, headers.length)
    .setBackground('#14533C')
    .setFontColor('#FAF8F4')
    .setFontWeight('bold')
    .setVerticalAlignment('middle');
  sheet.setRowHeight(1, 28);
}

/**
 * Fail-closed token validator: requires a strong SYNC_TOKEN (16+ chars) in
 * Script Properties before accepting any remote request.
 *
 * NOTE: For maximum security (zero public URLs, least-privilege drive.file OAuth),
 * use the extension's built-in Direct Google Sheets API v4 OAuth mode instead of
 * deploying this Apps Script as a public Web App.
 */
function validateToken(provided) {
  const expected = PropertiesService.getScriptProperties().getProperty('SYNC_TOKEN');
  if (!expected || String(expected).trim().length < 16) {
    return false;
  }
  const a = String(provided || '').trim();
  const b = String(expected).trim();
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * HTTP GET handler is disabled for data reads so secrets are never passed in URLs.
 */
function doGet() {
  return jsonResponse({
    ok: false,
    error: 'GET access disabled for security. Use the Chrome extension Direct Google Sheets OAuth mode (drive.file) instead.'
  });
}

/**
 * HTTP POST handler: requires SYNC_TOKEN in JSON body (fail-closed).
 */
function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);

  try {
    const raw = (e && e.postData && e.postData.contents) || '{}';
    const payload = JSON.parse(raw);

    if (!validateToken(payload.token)) {
      return jsonResponse({
        ok: false,
        error: 'Unauthorized: configure a 16+ char SYNC_TOKEN in Script Properties and send it in the POST body.'
      });
    }

    if (payload.action === 'read_data') {
      const ssRead = SpreadsheetApp.getActiveSpreadsheet();
      return jsonResponse({
        ok: true,
        spreadsheetName: ssRead.getName(),
        games: readSheetAsObjects(ssRead.getSheetByName(SHEETS.GAMES)),
        plateAppearances: readSheetAsObjects(ssRead.getSheetByName(SHEETS.PA)),
        pitches: readSheetAsObjects(ssRead.getSheetByName(SHEETS.PITCHES))
      });
    }

    if (!payload.game || !payload.game.game_id) {
      return jsonResponse({ ok: false, error: 'Missing game.game_id in request payload.' });
    }

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    ensureAllTabsExist(ss);

    const game = payload.game;
    const gameId = String(game.game_id);
    const plateAppearances = Array.isArray(payload.plateAppearances) ? payload.plateAppearances : [];
    const pitches = Array.isArray(payload.pitches) ? payload.pitches : [];

    // Upsert game row and replace existing PA & Pitch rows for this game_id (idempotent sync)
    replaceRowsByGameId(ss.getSheetByName(SHEETS.GAMES), HEADERS[SHEETS.GAMES], gameId, [game], 'game_id');
    replaceRowsByGameId(ss.getSheetByName(SHEETS.PA), HEADERS[SHEETS.PA], gameId, plateAppearances, 'game_id');
    replaceRowsByGameId(ss.getSheetByName(SHEETS.PITCHES), HEADERS[SHEETS.PITCHES], gameId, pitches, 'game_id');

    rebuildSummaries();
    buildNativeSheetDashboard(ss);

    return jsonResponse({
      ok: true,
      game_id: gameId,
      pa_count: plateAppearances.length,
      pitch_count: pitches.length,
      synced_at: new Date().toISOString()
    });
  } catch (err) {
    return jsonResponse({ ok: false, error: err && err.message ? err.message : String(err) });
  } finally {
    lock.releaseLock();
  }
}

function ensureAllTabsExist(ss) {
  [SHEETS.GAMES, SHEETS.PA, SHEETS.PITCHES, SHEETS.PITCHERS, SHEETS.BATTERS].forEach((name) => {
    let sheet = ss.getSheetByName(name);
    if (!sheet) sheet = ss.insertSheet(name);
    ensureHeaders(sheet, HEADERS[name]);
  });
  if (!ss.getSheetByName(SHEETS.DASHBOARD)) {
    ss.insertSheet(SHEETS.DASHBOARD);
  }
}

function replaceRowsByGameId(sheet, headers, gameId, records, idField) {
  ensureHeaders(sheet, headers);
  const idColIdx = headers.indexOf(idField);
  const lastRow = sheet.getLastRow();

  let keptRows = [];
  if (lastRow > 1) {
    const existing = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
    keptRows = existing.filter((row) => String(row[idColIdx]) !== String(gameId));
  }

  const newRows = records.map((rec) =>
    headers.map((h) => {
      const v = rec[h];
      return v === undefined || v === null ? '' : v;
    })
  );

  const combined = keptRows.concat(newRows);

  if (lastRow > 1) {
    sheet.getRange(2, 1, lastRow - 1, headers.length).clearContent();
  }
  if (combined.length > 0) {
    sheet.getRange(2, 1, combined.length, headers.length).setValues(combined);
  }
}

function readSheetAsObjects(sheet) {
  if (!sheet) return [];
  const lastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();
  if (lastRow < 2 || lastCol < 1) return [];

  const values = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  const headers = values[0];
  const out = [];

  for (let r = 1; r < values.length; r++) {
    const row = values[r];
    if (row.every((cell) => cell === '' || cell === null)) continue;
    const obj = {};
    for (let c = 0; c < headers.length; c++) {
      let val = row[c];
      if (val instanceof Date) val = val.toISOString().slice(0, 10);
      obj[headers[c]] = val;
    }
    out.push(obj);
  }
  return out;
}

/**
 * Rebuild Pitcher_Summary and Batter_Summary tabs from Pitches + Plate_Appearances.
 */
function rebuildSummaries() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  ensureAllTabsExist(ss);

  const pas = readSheetAsObjects(ss.getSheetByName(SHEETS.PA));
  const pitches = readSheetAsObjects(ss.getSheetByName(SHEETS.PITCHES));

  // --- Pitcher aggregation ---
  const pMap = {};
  pitches.forEach((p) => {
    const name = p.pitcher || 'Unknown Pitcher';
    if (!pMap[name]) {
      pMap[name] = {
        games: {}, bf: 0, pitches: 0, strikes: 0, balls: 0, called: 0,
        swings: 0, whiffs: 0, fpTotal: 0, fpStrikes: 0,
        k: 0, bb: 0, h: 0, hr: 0, velos: []
      };
    }
    const m = pMap[name];
    m.games[p.game_id] = true;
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
  });

  pas.forEach((pa) => {
    const name = pa.pitcher || 'Unknown Pitcher';
    if (!pMap[name]) {
      pMap[name] = {
        games: {}, bf: 0, pitches: 0, strikes: 0, balls: 0, called: 0,
        swings: 0, whiffs: 0, fpTotal: 0, fpStrikes: 0,
        k: 0, bb: 0, h: 0, hr: 0, velos: []
      };
    }
    const m = pMap[name];
    m.games[pa.game_id] = true;
    m.bf += 1;
    if (pa.outcome_category === 'K') m.k += 1;
    if (pa.outcome_category === 'BB') m.bb += 1;
    if (['1B', '2B', '3B', 'HR'].indexOf(pa.outcome_category) >= 0) m.h += 1;
    if (pa.outcome_category === 'HR') m.hr += 1;
  });

  const pitcherRows = Object.keys(pMap)
    .map((name) => {
      const m = pMap[name];
      const avgV = m.velos.length ? round(m.velos.reduce((a, b) => a + b, 0) / m.velos.length, 1) : '';
      const maxV = m.velos.length ? round(Math.max.apply(null, m.velos), 1) : '';
      return [
        name,
        Object.keys(m.games).length,
        m.bf,
        m.pitches,
        m.strikes,
        m.balls,
        m.pitches ? round(m.strikes / m.pitches, 3) : 0,
        m.fpTotal ? round(m.fpStrikes / m.fpTotal, 3) : 0,
        m.swings ? round(m.whiffs / m.swings, 3) : 0,
        m.pitches ? round((m.called + m.whiffs) / m.pitches, 3) : 0,
        m.k,
        m.bb,
        m.h,
        m.hr,
        m.bf ? round(m.pitches / m.bf, 2) : 0,
        avgV,
        maxV
      ];
    })
    .sort((a, b) => b[3] - a[3]);

  const pSheet = ss.getSheetByName(SHEETS.PITCHERS);
  writeSummaryTable(pSheet, HEADERS[SHEETS.PITCHERS], pitcherRows);
  if (pitcherRows.length > 0) {
    pSheet.getRange(2, 7, pitcherRows.length, 4).setNumberFormat('0.0%');
  }

  // --- Batter aggregation ---
  const bMap = {};
  pas.forEach((pa) => {
    const name = pa.batter || 'Unknown Batter';
    if (!bMap[name]) {
      bMap[name] = {
        team: pa.batting_team || '', games: {}, pa: 0, ab: 0,
        h: 0, b1: 0, b2: 0, b3: 0, hr: 0, bb: 0, hbp: 0, sf: 0, k: 0,
        rbi: 0, pitches: 0, qab: 0
      };
    }
    const b = bMap[name];
    b.games[pa.game_id] = true;
    b.pa += 1;
    b.pitches += Number(pa.pitches_in_pa || 0);
    b.rbi += Number(pa.rbi || 0);
    const cat = pa.outcome_category;
    if (['BB', 'HBP', 'SF', 'SH', 'CI'].indexOf(cat) === -1) b.ab += 1;
    if (['1B', '2B', '3B', 'HR'].indexOf(cat) >= 0) b.h += 1;
    if (cat === '1B') b.b1 += 1;
    if (cat === '2B') b.b2 += 1;
    if (cat === '3B') b.b3 += 1;
    if (cat === 'HR') b.hr += 1;
    if (cat === 'BB') b.bb += 1;
    if (cat === 'HBP') b.hbp += 1;
    if (cat === 'SF') b.sf += 1;
    if (cat === 'K') b.k += 1;

    if (Number(pa.pitches_in_pa || 0) >= 6 || ['2B', '3B', 'HR', 'BB', 'SF', 'SH'].indexOf(cat) >= 0 || pa.batted_ball_type === 'LD' || Number(pa.rbi || 0) > 0) {
      b.qab += 1;
    }
  });

  const batterRows = Object.keys(bMap)
    .map((name) => {
      const b = bMap[name];
      const tb = b.b1 + 2 * b.b2 + 3 * b.b3 + 4 * b.hr;
      const avg = b.ab ? b.h / b.ab : 0;
      const obpDen = b.ab + b.bb + b.hbp + b.sf;
      const obp = obpDen ? (b.h + b.bb + b.hbp) / obpDen : 0;
      const slg = b.ab ? tb / b.ab : 0;
      return [
        name, b.team, Object.keys(b.games).length, b.pa, b.ab, b.h,
        b.b1, b.b2, b.b3, b.hr, b.bb, b.hbp, b.k, b.rbi,
        round(avg, 3), round(obp, 3), round(slg, 3), round(obp + slg, 3),
        b.pa ? round(b.pitches / b.pa, 2) : 0,
        b.pa ? round(b.qab / b.pa, 3) : 0
      ];
    })
    .sort((a, b) => b[17] - a[17]);

  const bSheet = ss.getSheetByName(SHEETS.BATTERS);
  writeSummaryTable(bSheet, HEADERS[SHEETS.BATTERS], batterRows);
  if (batterRows.length > 0) {
    bSheet.getRange(2, 15, batterRows.length, 4).setNumberFormat('.000');
    bSheet.getRange(2, 20, batterRows.length, 1).setNumberFormat('0.0%');
  }
}

function writeSummaryTable(sheet, headers, rows) {
  ensureHeaders(sheet, headers);
  const lastRow = sheet.getLastRow();
  if (lastRow > 1) {
    sheet.getRange(2, 1, lastRow - 1, headers.length).clearContent();
  }
  if (rows.length > 0) {
    sheet.getRange(2, 1, rows.length, headers.length).setValues(rows);
  }
}

/**
 * Build a native Google Sheets Dashboard tab with KPI cards and embedded charts.
 */
function buildNativeSheetDashboard(ss) {
  const dash = ss.getSheetByName(SHEETS.DASHBOARD) || ss.insertSheet(SHEETS.DASHBOARD);
  dash.clear();
  dash.getCharts().forEach((c) => dash.removeChart(c));

  dash.getRange('A1:G1').merge()
    .setValue('⚾ GameChanger Baseball Play-by-Play & Pitch Dashboard')
    .setBackground('#14533C')
    .setFontColor('#FAF8F4')
    .setFontSize(15)
    .setFontWeight('bold')
    .setVerticalAlignment('middle');
  dash.setRowHeight(1, 38);

  const kpiLabels = [
    ['Games Synced', 'Plate Appearances', 'Total Pitches', 'Strike %', 'Whiff %', 'Pitches / PA', 'Last Updated']
  ];
  const kpiFormulas = [[
    '=MAX(0, COUNTA(Games!A2:A))',
    '=MAX(0, COUNTA(Plate_Appearances!A2:A))',
    '=MAX(0, COUNTA(Pitches!A2:A))',
    '=IFERROR(COUNTIF(Pitches!P2:P, TRUE) / COUNTA(Pitches!A2:A), 0)',
    '=IFERROR(COUNTIF(Pitches!S2:S, TRUE) / COUNTIF(Pitches!R2:R, TRUE), 0)',
    '=IFERROR(COUNTA(Pitches!A2:A) / COUNTA(Plate_Appearances!A2:A), 0)',
    new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
  ]];

  dash.getRange('A3:G3').setValues(kpiLabels)
    .setBackground('#EFECE3')
    .setFontColor('#3A453F')
    .setFontWeight('bold')
    .setHorizontalAlignment('center');

  dash.getRange('A4:G4').setValues(kpiFormulas)
    .setBackground('#FFFFFF')
    .setFontSize(14)
    .setFontWeight('bold')
    .setHorizontalAlignment('center');

  dash.getRange('D4:E4').setNumberFormat('0.0%');
  dash.getRange('F4').setNumberFormat('0.00');
  dash.setRowHeight(4, 34);

  // Pitch Outcome Summary table for Chart
  dash.getRange('A6:B6').setValues([['Pitch Result', 'Count']])
    .setBackground('#14533C').setFontColor('#FFFFFF').setFontWeight('bold');
  const outcomeRows = [
    ['Called Strike', '=COUNTIF(Pitches!O2:O, "Called Strike")'],
    ['Swinging Strike', '=COUNTIF(Pitches!O2:O, "Swinging Strike")'],
    ['Foul', '=COUNTIF(Pitches!O2:O, "Foul*")'],
    ['In Play', '=COUNTIF(Pitches!O2:O, "In Play")'],
    ['Ball', '=COUNTIF(Pitches!O2:O, "Ball") + COUNTIF(Pitches!O2:O, "Hit By Pitch")']
  ];
  dash.getRange(7, 1, outcomeRows.length, 2).setValues(outcomeRows);

  // Chart 1: Pitch Outcome Donut
  const chart1 = dash.newChart()
    .setChartType(Charts.ChartType.PIE)
    .addRange(dash.getRange('A6:B11'))
    .setPosition(6, 4, 0, 0)
    .setOption('title', 'Pitch Outcome Mix')
    .setOption('pieHole', 0.45)
    .setOption('width', 440)
    .setOption('height', 260)
    .build();
  dash.insertChart(chart1);

  // Chart 2: Pitcher Workload (if Pitcher_Summary has rows)
  const pSheet = ss.getSheetByName(SHEETS.PITCHERS);
  if (pSheet && pSheet.getLastRow() >= 2) {
    const pLast = Math.min(pSheet.getLastRow(), 15);
    const chart2 = dash.newChart()
      .setChartType(Charts.ChartType.COLUMN)
      .addRange(pSheet.getRange(1, 1, pLast, 1))
      .addRange(pSheet.getRange(1, 4, pLast, 2))
      .setPosition(20, 1, 0, 0)
      .setOption('title', 'Pitcher Workload (Total Pitches vs Strikes)')
      .setOption('width', 520)
      .setOption('height', 280)
      .build();
    dash.insertChart(chart2);
  }

  // Chart 3: Batter OPS Leaders
  const bSheet = ss.getSheetByName(SHEETS.BATTERS);
  if (bSheet && bSheet.getLastRow() >= 2) {
    const bLast = Math.min(bSheet.getLastRow(), 15);
    const chart3 = dash.newChart()
      .setChartType(Charts.ChartType.BAR)
      .addRange(bSheet.getRange(1, 1, bLast, 1))
      .addRange(bSheet.getRange(1, 18, bLast, 1))
      .setPosition(20, 6, 0, 0)
      .setOption('title', 'Batter OPS Leaders')
      .setOption('width', 460)
      .setOption('height', 280)
      .build();
    dash.insertChart(chart3);
  }

  dash.autoResizeColumns(1, 7);
}

function toBool(v) {
  return v === true || String(v).toLowerCase() === 'true';
}

function round(num, decimals) {
  const f = Math.pow(10, decimals);
  return Math.round(num * f) / f;
}
