'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const GCParser = require('../extension/src/parser.js');

test('classifies pitch types, results, and velocities accurately', () => {
  const cs = GCParser.classifyPitch('Strike 1 looking Fastball 81 mph');
  assert.equal(cs.pitch_result, 'Called Strike');
  assert.equal(cs.is_strike, true);
  assert.equal(cs.is_swing, false);
  assert.equal(cs.pitch_type, 'Fastball');
  assert.equal(cs.velocity_mph, 81);

  const ss = GCParser.classifyPitch('Strike 2 swinging Slider 68 mph');
  assert.equal(ss.pitch_result, 'Swinging Strike');
  assert.equal(ss.is_strike, true);
  assert.equal(ss.is_swing, true);
  assert.equal(ss.is_whiff, true);
  assert.equal(ss.pitch_type, 'Slider');
  assert.equal(ss.velocity_mph, 68);

  const foul = GCParser.classifyPitch('Foul Changeup 71.5 mph');
  assert.equal(foul.pitch_result, 'Foul');
  assert.equal(foul.is_foul, true);
  assert.equal(foul.is_strike, true);
  assert.equal(foul.velocity_mph, 71.5);

  const ball = GCParser.classifyPitch('Ball 2 Curveball 64 mph');
  assert.equal(ball.pitch_result, 'Ball');
  assert.equal(ball.is_ball, true);
  assert.equal(ball.is_strike, false);
});

test('parses GameChanger play-by-play text with accurate count progression and two-strike fouls', () => {
  const sample = `
Top 1st
Pitcher: Dylan Brooks
Marcus Vance vs Dylan Brooks
Ball 1 Fastball 76 mph
Strike 1 looking Fastball 77 mph
Strike 2 swinging Slider 68 mph
Foul Fastball 77 mph
Foul Slider 67 mph
In play, run(s)
Marcus Vance doubles on a line drive to left-center field.
Caleb Ortiz vs Dylan Brooks
Ball 1 Fastball 75 mph
Ball 2 Fastball 76 mph
Ball 3 Changeup 69 mph
Ball 4 Fastball 75 mph
Caleb Ortiz walks.
`;

  const parsed = GCParser.parsePlayByPlayText(sample, {
    game_id: 'test-game-1',
    game_date: '2026-04-12',
    away_team: 'Oakridge Eagles',
    home_team: 'Westside Wolves'
  });

  assert.equal(parsed.game.game_id, 'test-game-1');
  assert.equal(parsed.plateAppearances.length, 2);
  assert.equal(parsed.pitches.length, 10);

  // First PA: 6 pitches, count stays at 1-2 during two-strike fouls
  const pa1 = parsed.plateAppearances[0];
  assert.equal(pa1.batter, 'Marcus Vance');
  assert.equal(pa1.pitcher, 'Dylan Brooks');
  assert.equal(pa1.outcome_category, '2B');
  assert.equal(pa1.batted_ball_type, 'LD');
  assert.equal(pa1.hit_location, 'LCF');
  assert.equal(pa1.pitches_in_pa, 6);

  const pa1Pitches = parsed.pitches.filter((p) => p.pa_id === pa1.pa_id);
  assert.deepEqual(
    pa1Pitches.map((p) => p.count_before),
    ['0-0', '1-0', '1-1', '1-2', '1-2', '1-2']
  );

  // Second PA: 4-pitch walk
  const pa2 = parsed.plateAppearances[1];
  assert.equal(pa2.outcome_category, 'BB');
  assert.equal(pa2.balls, 4);
  assert.equal(pa2.strikes, 0);
});

test('parses GameChanger API /plays JSON payload with ${uuid} player template resolution', () => {
  const payloads = [
    {
      url: 'https://api.team-manager.gc.com/teams/team-1/players',
      data: [
        { id: 'p-11111111', first_name: 'Liam', last_name: 'Harper' },
        { id: 'p-22222222', first_name: 'Mateo', last_name: 'Alvarez' }
      ]
    },
    {
      url: 'https://api.team-manager.gc.com/game-stream-processing/game-abc12345/plays',
      data: {
        away_team: { name: 'Eagles' },
        home_team: { name: 'Wolves' },
        plays: [
          {
            inning: 1,
            half: 'Top',
            batter_id: 'p-11111111',
            pitcher_id: 'p-22222222',
            outs_before: 0,
            final_details: ['${p-11111111} homers on a fly ball to center field.'],
            messages: [
              { text: 'Strike 1 looking Fastball 81 mph' },
              { text: 'Ball 1 Curveball 68 mph' },
              { text: 'In play, run(s)' }
            ]
          }
        ]
      }
    }
  ];

  const parsed = GCParser.parseGameChangerPayloads(payloads, { game_date: '2026-05-01' });
  assert.equal(parsed.game.game_id, 'game-abc12345');
  assert.equal(parsed.game.away_team, 'Eagles');
  assert.equal(parsed.game.away_score, 1);
  assert.equal(parsed.plateAppearances.length, 1);
  assert.equal(parsed.plateAppearances[0].batter, 'Liam Harper');
  assert.equal(parsed.plateAppearances[0].pitcher, 'Mateo Alvarez');
  assert.equal(parsed.plateAppearances[0].outcome_category, 'HR');
  assert.equal(parsed.pitches.length, 3);
  assert.equal(parsed.pitches[0].velocity_mph, 81);
});

test('computes pitcher, batter, count matrix, and CSV exports cleanly', () => {
  const sampleCode = fs.readFileSync(path.join(__dirname, '../dashboard/sample-data.js'), 'utf8');
  const sandbox = { GCParser };
  const fn = new Function('self', sampleCode);
  fn(sandbox);

  const data = sandbox.GCSampleData.buildSampleDataset(GCParser);
  assert.equal(data.games.length, 3);
  assert.ok(data.plateAppearances.length >= 60, 'Expected >= 60 sample PAs');
  assert.ok(data.pitches.length >= 180, 'Expected >= 180 sample pitches');

  const analytics = GCParser.computeAnalytics(data.games, data.plateAppearances, data.pitches);
  assert.ok(analytics.kpis.strikePct > 50 && analytics.kpis.strikePct < 85);
  assert.ok(analytics.pitchers.length >= 5);
  assert.ok(analytics.batters.length >= 15);
  assert.ok(analytics.countMatrix['0-0'].pitches === data.plateAppearances.length);

  const csv = GCParser.toCSV(data.pitches.slice(0, 5));
  const csvLines = csv.split('\r\n');
  assert.equal(csvLines.length, 6);
  assert.ok(csvLines[0].includes('pitch_id,pa_id,game_id'));
});

test('extension manifest.json is valid Firefox MV3 JSON with gecko ID, identity OAuth, and least-privilege hosts', () => {
  const extRoot = path.join(__dirname, '../extension');
  const manifest = JSON.parse(fs.readFileSync(path.join(extRoot, 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.browser_specific_settings && manifest.browser_specific_settings.gecko && manifest.browser_specific_settings.gecko.id);
  assert.ok(Array.isArray(manifest.background.scripts) && manifest.background.scripts.length >= 2);
  assert.ok(manifest.permissions.includes('identity'));
  assert.ok(manifest.host_permissions.includes('https://sheets.googleapis.com/*'));
  assert.ok(!manifest.host_permissions.includes('https://script.google.com/*'));
  for (const bgScript of manifest.background.scripts) {
    assert.ok(fs.existsSync(path.join(extRoot, bgScript)), `Missing ${bgScript}`);
  }
  assert.ok(fs.existsSync(path.join(extRoot, manifest.action.default_popup)));
  for (const cs of manifest.content_scripts) {
    for (const jsFile of cs.js) {
      assert.ok(fs.existsSync(path.join(extRoot, jsFile)), `Missing ${jsFile}`);
    }
  }
  for (const iconPath of Object.values(manifest.icons)) {
    assert.ok(fs.existsSync(path.join(extRoot, iconPath)), `Missing ${iconPath}`);
  }
});

test('sheets-oauth uses strictly drive.file scope and merges games idempotently', () => {
  const SheetsOAuth = require('../extension/src/sheets-oauth.js');
  assert.equal(SheetsOAuth.SCOPE, 'https://www.googleapis.com/auth/drive.file');

  const stamped = SheetsOAuth.formatTimestampedSheetTitle('GameChanger Pitch & Play Log', new Date(2026, 11, 1, 17, 9, 5));
  assert.equal(stamped, 'GameChanger Pitch & Play Log (2026-12-01 17:09:05)');
  assert.equal(SheetsOAuth.formatTimestampedSheetTitle(stamped, new Date(2026, 11, 1, 18, 0, 0)), stamped);

  const createBody = SheetsOAuth.buildSpreadsheetCreateBody('My 2026 Baseball Log');
  assert.equal(createBody.properties.title, 'My 2026 Baseball Log');
  assert.deepEqual(
    createBody.sheets.map((s) => s.properties.title),
    ['Sheet_Dashboard', 'Games', 'Plate_Appearances', 'Pitches', 'Box_Score_Stats', 'Pitcher_Summary', 'Batter_Summary']
  );

  // Idempotent merge + safe migration from older 12-column Games header
  const oldHeaders = [
    'game_id', 'game_date', 'away_team', 'home_team', 'away_score', 'home_score',
    'innings', 'total_pa', 'total_pitches', 'source', 'synced_at', 'source_url'
  ];
  const headers = SheetsOAuth.HEADERS.Games;
  const existing = [
    oldHeaders,
    ['game-1', '2026-04-01', 'A', 'B', 1, 0, 7, 20, 80, 'old', '', ''],
    ['game-2', '2026-04-05', 'C', 'D', 4, 3, 7, 30, 110, 'gc', '', '']
  ];
  const merged = SheetsOAuth.mergeRowsByGameId(existing, headers, 'game-1', [
    { game_id: 'game-1', game_date: '2026-04-01', game_type: 'scrimmage', is_scrimmage: true, away_team: 'A', home_team: 'B', away_score: 5, home_score: 2 }
  ]);
  assert.equal(merged.length, 3); // header + game-2 + updated game-1
  const objs = SheetsOAuth.rowsToObjects(merged);
  assert.equal(objs.find((r) => r.game_id === 'game-2').away_score, 4);
  assert.equal(objs.find((r) => r.game_id === 'game-1').away_score, 5);
  assert.equal(objs.find((r) => r.game_id === 'game-1').game_type, 'scrimmage');
});

test('strictly excludes non-games and discriminates regular games vs scrimmages', () => {
  const schedPayloads = [
    {
      url: 'https://api.team-manager.gc.com/teams/team-abc123/schedule',
      data: [
        {
          event: { id: 'evt-11111111', event_type: 'game', status: 'completed', start: { datetime: '2026-04-12T18:00:00Z' } },
          pregame_data: { opponent_name: 'Westside Wolves', score: '5-2' }
        },
        {
          event: { id: 'evt-22222222', event_type: 'practice', title: 'Team Practice', start: { datetime: '2026-04-14T18:00:00Z' } }
        },
        {
          event: { id: 'evt-33333333', event_type: 'other', title: 'Team Dinner', start: { datetime: '2026-04-15T18:00:00Z' } }
        },
        {
          event: { id: 'evt-44444444', event_type: 'game', sub_type: ['scrimmage'], status: 'completed', start: { datetime: '2026-04-16T18:00:00Z' } },
          pregame_data: { opponent_name: 'Eastside Bears (Scrimmage)', score: '4-4' }
        },
        {
          event: { id: 'evt-55555555', event_type: 'game', status: 'canceled', start: { datetime: '2026-04-17T18:00:00Z' } },
          pregame_data: { opponent_name: 'Rainout Team' }
        }
      ]
    }
  ];
  const res = GCParser.extractScheduleFromPayloads(schedPayloads, 'https://web.gc.com/teams/team-abc123/schedule');
  assert.equal(res.games.length, 2);
  assert.ok(res.excludedIds.includes('evt-22222222'));
  assert.ok(res.excludedIds.includes('evt-33333333'));
  assert.ok(res.excludedIds.includes('evt-55555555'));

  const regular = res.games.find((g) => g.gameId === 'evt-11111111');
  const scrim = res.games.find((g) => g.gameId === 'evt-44444444');
  assert.equal(regular.gameType, 'regular');
  assert.equal(regular.isScrimmage, false);
  assert.equal(scrim.gameType, 'scrimmage');
  assert.equal(scrim.isScrimmage, true);

  const boxRows = GCParser.normalizeBoxScoreRows(
    [
      { player: 'Marcus Vance', AB: 4, R: 2, H: 3, RBI: 1, BB: 0, SO: 1 },
      { player: 'Mateo Alvarez', IP: '5.0', H: 3, ER: 1, BB: 1, SO: 7, '#P': 74, S: 52 },
      { player: 'Totals', AB: 30, H: 10 }
    ],
    { game_id: 'evt-44444444', game_date: '2026-04-16', game_type: 'scrimmage', team: 'Oakridge Eagles' }
  );
  assert.equal(boxRows.length, 2);
  assert.equal(boxRows[0].game_type, 'scrimmage');
  assert.equal(boxRows[0].stat_group, 'batting');
  assert.equal(boxRows[1].stat_group, 'pitching');
  assert.equal(boxRows[1].pitches, 74);
});

test('falls back to JSON-stringified /events pitch stream when /plays lacks pitches and backfills Box Score pitches', () => {
  const payloads = [
    {
      url: 'https://api.team-manager.gc.com/teams/team-1/players',
      data: [
        { id: 'bat-1', first_name: 'Marcus', last_name: 'Vance' },
        { id: 'pit-1', first_name: 'Mateo', last_name: 'Alvarez' }
      ]
    },
    {
      // /plays returns PA summary without pitch details
      url: 'https://api.team-manager.gc.com/game-stream-processing/game-xyz999/plays',
      data: {
        plays: [
          {
            inning: 1,
            half: 'Top',
            batter_id: 'bat-1',
            pitcher_id: 'pit-1',
            final_details: ['${bat-1} strikes out swinging.']
          }
        ]
      }
    },
    {
      // /events contains stringified event_data JSON with actual pitch calls
      url: 'https://api.team-manager.gc.com/game-streams/game-xyz999/events',
      data: [
        { event_data: JSON.stringify({ code: 'pitch', attributes: { batter_id: 'bat-1', pitcher_id: 'pit-1', pitch_result: 'ball', pitch_type: 'Fastball', velocity_mph: 80 } }) },
        { event_data: JSON.stringify({ code: 'pitch', attributes: { batter_id: 'bat-1', pitcher_id: 'pit-1', pitch_result: 'called_strike', pitch_type: 'Fastball', velocity_mph: 81 } }) },
        { event_data: JSON.stringify({ code: 'pitch', attributes: { batter_id: 'bat-1', pitcher_id: 'pit-1', pitch_result: 'foul_ball', pitch_type: 'Slider', velocity_mph: 71 } }) },
        { event_data: JSON.stringify({ code: 'pitch', attributes: { batter_id: 'bat-1', pitcher_id: 'pit-1', pitch_result: 'swing_and_miss', pitch_type: 'Slider', velocity_mph: 70 } }) }
      ]
    }
  ];

  const parsed = GCParser.parseGameChangerPayloads(payloads, { game_date: '2026-05-10' });
  assert.equal(parsed.pitches.length, 4);
  assert.equal(parsed.game.total_pitches, 4);
  assert.equal(parsed.pitches[0].pitch_result, 'Ball');
  assert.equal(parsed.pitches[3].pitch_result, 'Swinging Strike');

  // Box Score pitch parsing from combined P-S, footnotes, and pitch-log backfill
  const footnotes = GCParser.parsePitchingFootnotes('Pitches-strikes: Cooper Hayes 42-29, Riley Grant 18-11');
  assert.equal(footnotes['cooper hayes'].pitches, 42);
  assert.equal(footnotes['cooper hayes'].strikes, 29);

  const rawBox = GCParser.normalizeBoxScoreRows(
    [
      { player: 'Mateo Alvarez', IP: '1.0', H: 0, ER: 0, BB: 0, SO: 1 }, // blank pitches -> backfilled from pitch log
      { player: 'Cooper Hayes', IP: '2.0', H: 1, ER: 0, BB: 1, SO: 3 },  // blank pitches -> backfilled from footnote
      { player: 'Drew Callahan', IP: '3.0', 'P-S': '51-34', SO: 4 },     // combined P-S column
      { player: 'Marcus Vance', AB: 1, H: 0, SO: 1 }                     // batter -> backfilled pitches seen
    ],
    { game_id: 'game-xyz999', game_date: '2026-05-10' }
  );
  const enriched = GCParser.enrichBoxScoreWithPitches(rawBox, parsed.pitches, footnotes);

  assert.equal(enriched.find((r) => r.player === 'Mateo Alvarez').pitches, 4);
  assert.equal(enriched.find((r) => r.player === 'Mateo Alvarez').strikes, 3);
  assert.equal(enriched.find((r) => r.player === 'Cooper Hayes').pitches, 42);
  assert.equal(enriched.find((r) => r.player === 'Cooper Hayes').strikes, 29);
  assert.equal(enriched.find((r) => r.player === 'Drew Callahan').pitches, 51);
  assert.equal(enriched.find((r) => r.player === 'Drew Callahan').strikes, 34);
  assert.equal(enriched.find((r) => r.player === 'Marcus Vance').pitches, 4);
});

test('never emits fake 0-0 pitches from final_details outcome sentences, extracts pitcher names, and uses real /events pitches over schedule endpoints', () => {
  // Exact real-world sentences from game 0d19e543-1732-4e3a-8ea6-78cb3e7cd7e1
  const sentences = [
    'Zack Castaneda strikes out swinging, Robb Talbott pitching',
    'Dustin Moeller is out on foul tip, Garrett Hays pitching',
    'Robb Talbott is hit by pitch, Garrett Hays pitching',
    'Josh Adams strikes out looking, Garrett Hays pitching'
  ];
  for (const s of sentences) {
    assert.equal(GCParser.isOutcomeSentence(s), true, `Expected outcome sentence: ${s}`);
    assert.equal(GCParser.classifyPitch(s), null, `Must not classify outcome sentence as pitch: ${s}`);
  }
  assert.equal(GCParser.extractPitcherFromText(sentences[0]), 'Robb Talbott');
  assert.equal(GCParser.extractPitcherFromText(sentences[1]), 'Garrett Hays');

  const playsOnly = [
    {
      url: 'https://api.team-manager.gc.com/game-stream-processing/0d19e543-1732-4e3a-8ea6-78cb3e7cd7e1/plays',
      data: {
        plays: [
          {
            inning: 2,
            half: 'Top',
            outs: 2,
            final_details: [
              { template: 'Zack Castaneda strikes out swinging, Robb Talbott pitching' },
              { template: 'Half inning ends' }
            ]
          },
          {
            inning: 5,
            half: 'Bottom',
            outs: 1,
            final_details: [
              { template: 'Dustin Moeller is out on foul tip, Garrett Hays pitching' },
              { template: '2 outs' }
            ]
          },
          {
            inning: 5,
            half: 'Bottom',
            outs: 1,
            final_details: [
              { template: 'Robb Talbott is hit by pitch, Garrett Hays pitching' },
              { template: 'Runner on 1st' }
            ]
          }
        ]
      }
    }
  ];

  // With only summary /plays (no pitch array), pitches MUST be 0 (not bogus 1-pitch outcome rows) and pitcher names MUST be extracted
  const parsedPlaysOnly = GCParser.parseGameChangerPayloads(playsOnly, { game_date: '2026-09-14' });
  assert.equal(parsedPlaysOnly.pitches.length, 0);
  assert.equal(parsedPlaysOnly.plateAppearances.length, 3);
  assert.equal(parsedPlaysOnly.plateAppearances[0].pitcher, 'Robb Talbott');
  assert.equal(parsedPlaysOnly.plateAppearances[1].pitcher, 'Garrett Hays');
  assert.equal(parsedPlaysOnly.plateAppearances[1].outcome_category, 'K');
  assert.equal(parsedPlaysOnly.plateAppearances[2].pitcher, 'Garrett Hays');

  // Now include a distracting team schedule payload BEFORE the real /game-streams/.../events pitch stream
  const fullPayloads = [
    {
      url: 'https://api.team-manager.gc.com/teams/team-1/schedule',
      data: [
        {
          event: { id: '0d19e543-1732-4e3a-8ea6-78cb3e7cd7e1', event_type: 'game', status: 'completed' },
          pregame_data: { opponent_name: 'Rivals' }
        }
      ]
    },
    ...playsOnly,
    {
      url: 'https://api.team-manager.gc.com/game-streams/0d19e543-1732-4e3a-8ea6-78cb3e7cd7e1/events',
      data: [
        { event_data: JSON.stringify({ code: 'new_inning', attributes: { inning: 2, half: 'Top' } }) },
        { event_data: JSON.stringify({ code: 'pitch', attributes: { batter: 'Zack Castaneda', pitch_result: 'ball' } }) },
        { event_data: JSON.stringify({ code: 'pitch', attributes: { batter: 'Zack Castaneda', pitch_result: 'called_strike' } }) },
        { event_data: JSON.stringify({ code: 'pitch', attributes: { batter: 'Zack Castaneda', pitch_result: 'foul_ball' } }) },
        { event_data: JSON.stringify({ code: 'pitch', attributes: { batter: 'Zack Castaneda', pitch_result: 'swinging_strike' } }) },
        { event_data: JSON.stringify({ code: 'new_inning', attributes: { inning: 5, half: 'Bottom' } }) },
        { event_data: JSON.stringify({ code: 'pitch', attributes: { batter: 'Dustin Moeller', pitch_result: 'ball' } }) },
        { event_data: JSON.stringify({ code: 'pitch', attributes: { batter: 'Dustin Moeller', pitch_result: 'called_strike' } }) },
        { event_data: JSON.stringify({ code: 'pitch', attributes: { batter: 'Dustin Moeller', pitch_result: 'called_strike' } }) },
        { event_data: JSON.stringify({ code: 'pitch', attributes: { batter: 'Dustin Moeller', pitch_result: 'swinging_strike' } }) },
        { event_data: JSON.stringify({ code: 'pitch', attributes: { batter: 'Robb Talbott', pitch_result: 'ball' } }) },
        { event_data: JSON.stringify({ code: 'pitch', attributes: { batter: 'Robb Talbott', pitch_result: 'hit_by_pitch' } }) }
      ]
    }
  ];

  const parsedFull = GCParser.parseGameChangerPayloads(fullPayloads, { game_date: '2026-09-14' });
  assert.equal(parsedFull.pitches.length, 10);
  assert.equal(parsedFull.plateAppearances.length, 3);
  // Real pitcher names enriched from /plays onto /events pitches & PAs
  assert.equal(parsedFull.pitches[0].pitcher, 'Robb Talbott');
  assert.equal(parsedFull.pitches[4].pitcher, 'Garrett Hays');
  assert.equal(parsedFull.pitches[9].pitcher, 'Garrett Hays');
  // Accurate count progression for Zack Castaneda's 4-pitch K
  const zackPitches = parsedFull.pitches.filter((p) => p.batter === 'Zack Castaneda');
  assert.deepEqual(zackPitches.map((p) => p.count_before), ['0-0', '1-0', '1-1', '1-2']);
  assert.deepEqual(zackPitches.map((p) => p.pitch_in_pa), [1, 2, 3, 4]);
});

test('extracts every pitch from /plays at_plate_details including terminal In Play pitches and handles web.gc.com card-order DOM', () => {
  const playsWithAtPlate = [
    {
      url: 'https://api.team-manager.gc.com/game-stream-processing/game-atplate-1/plays',
      data: {
        plays: [
          {
            inning: 1,
            half: 'Top',
            outs: 0,
            final_details: [{ template: 'Colin Estes singles on a line drive to center field, Robb Talbott pitching' }],
            at_plate_details: [
              { template: 'Ball 1' },
              { template: 'Strike 1 looking' },
              { template: 'Foul' }
            ]
          },
          {
            inning: 1,
            half: 'Top',
            outs: 0,
            final_details: [{ template: 'Zack Castaneda grounds out to shortstop, Robb Talbott pitching' }],
            at_plate_details: [] // First-pitch 0-0 ball in play
          }
        ]
      }
    }
  ];

  const parsed = GCParser.parseGameChangerPayloads(playsWithAtPlate, { game_date: '2026-09-14' });
  assert.equal(parsed.plateAppearances.length, 2);
  assert.equal(parsed.pitches.length, 5); // 3 pre-pitches + 1 In Play for Colin, 1 first-pitch In Play for Zack
  assert.deepEqual(
    parsed.pitches.filter((p) => p.batter === 'Colin Estes').map((p) => `${p.count_before}:${p.pitch_result}`),
    ['0-0:Ball', '1-0:Called Strike', '1-1:Foul', '1-2:In Play']
  );
  assert.deepEqual(
    parsed.pitches.filter((p) => p.batter === 'Zack Castaneda').map((p) => `${p.count_before}:${p.pitch_result}`),
    ['0-0:In Play']
  );
  assert.equal(parsed.pitches[0].pitcher, 'Robb Talbott');

  // Expanded web.gc.com Plays DOM in card order (outcome sentence ABOVE its expanded pitch list)
  const cardDomText = `
Top 2nd
Zack Castaneda strikes out swinging, Robb Talbott pitching
Ball 1
Strike 1 looking
Foul
Strike 3 swinging
Colin Estes singles on a ground ball to shortstop, Robb Talbott pitching
Ball 1
Strike 1 swinging
`;
  const domParsed = GCParser.parsePlayByPlayText(cardDomText, { game_id: 'dom-card-1', game_date: '2026-09-14' });
  assert.equal(domParsed.plateAppearances.length, 2);
  assert.equal(domParsed.pitches.length, 7); // 4 pitches for Zack K + 2 pre-pitches + 1 In Play for Colin 1B
  assert.equal(domParsed.pitches[0].batter, 'Zack Castaneda');
  assert.equal(domParsed.pitches[0].pitcher, 'Robb Talbott');
  assert.deepEqual(
    domParsed.pitches.filter((p) => p.batter === 'Colin Estes').map((p) => `${p.count_before}:${p.pitch_result}`),
    ['0-0:Ball', '1-0:Swinging Strike', '1-1:In Play']
  );

  // Collapsed Plays DOM with 0 pitch lines returns 0 pitches (so content.js knows to expand cards!)
  const collapsedDomText = `
Top 2nd
Zack Castaneda strikes out swinging, Robb Talbott pitching
Colin Estes singles on a ground ball to shortstop, Robb Talbott pitching
`;
  const collapsedParsed = GCParser.parsePlayByPlayText(collapsedDomText, { game_id: 'dom-collapsed-1', game_date: '2026-09-14' });
  assert.equal(collapsedParsed.plateAppearances.length, 2);
  assert.equal(collapsedParsed.pitches.length, 0);
});

test('generates timestamped per-run .log files with sanitized endpoints and pitch diagnostics', () => {
  const RunLogger = require('../extension/src/run-logger.js');

  const filename = RunLogger.buildLogFilename('batch-schedule', new Date(2026, 11, 1, 17, 15, 30));
  assert.equal(filename, 'gc-pitch-sync-logs/gc-sync-batch-schedule-2026-12-01_17-15-30.log');

  // Query parameters (e.g. signed tokens) must be stripped from logged URLs
  assert.equal(
    RunLogger.sanitizeUrlForLog('https://api.team-manager.gc.com/game-streams/abc123/events?token=secret123&sig=xyz'),
    'https://api.team-manager.gc.com/game-streams/abc123/events'
  );

  const run = RunLogger.createRunLog('single-game', {
    version: '1.4.5',
    spreadsheetId: 'sheet-123',
    spreadsheetTitle: 'GameChanger Pitch & Play Log (2026-12-01 17:09:05)'
  });
  run.logGameResult({
    game: {
      game_id: 'game-1',
      away_team: 'Eagles',
      home_team: 'Wolves',
      game_date: '2026-09-14',
      game_type: 'regular',
      source: 'gc-api-plays'
    },
    paCount: 12,
    pitchCount: 4,
    boxCount: 18,
    endpoints: ['https://api.team-manager.gc.com/game-stream-processing/game-1/plays?auth=SECRET'],
    samplePitches: [
      { pitch_in_game: 1, pitch_in_pa: 1, count_before: '0-0', pitch_result: 'Ball', batter: 'Zack Castaneda', pitcher: 'Robb Talbott', description: 'Ball 1' }
    ],
    syncStatus: 'Synced to Google Sheets'
  });

  const record = run.finalize({ Status: 'Captured & Synced', Pitches: 4 });
  assert.ok(record.filename.startsWith('gc-pitch-sync-logs/gc-sync-single-game-'));
  assert.ok(record.filename.endsWith('.log'));
  assert.ok(record.content.includes('Version     : v1.4.5'));
  assert.ok(record.content.includes('Incomplete pitches: 4 pitches for 12 plate appearances'));
  assert.ok(record.content.includes('https://api.team-manager.gc.com/game-stream-processing/game-1/plays'));
  assert.ok(!record.content.includes('SECRET'));
  assert.ok(record.content.includes('Robb Talbott'));
});

test('extracts and stamps team_name and season_year across games, PAs, pitches, box scores, schedule, and Sheets summaries for multi-team pulls', () => {
  const SheetsOAuth = require('../extension/src/sheets-oauth.js');

  assert.equal(GCParser.formatSeasonYear('fall', 2026), 'Fall 2026');
  assert.equal(GCParser.formatSeasonYear('2026 spring', ''), 'Spring 2026');
  assert.equal(GCParser.formatSeasonYear('', '', '2026-09-14'), '2026');

  const multiTeamPayloads = [
    {
      url: 'https://api.team-manager.gc.com/me/teams',
      data: [
        { id: 'team-eagles', name: 'Oakridge Eagles 14U', season_name: 'fall', season_year: 2026 },
        { id: 'team-wolves', name: 'Westside Wolves 15U', season_name: 'spring', season_year: 2027 }
      ]
    },
    {
      url: 'https://api.team-manager.gc.com/teams/team-eagles/schedule',
      data: [
        {
          event: { id: 'evt-multi-1', event_type: 'game', status: 'completed', start: { datetime: '2026-09-14T18:00:00Z' } },
          pregame_data: { opponent_name: 'Rivals', score: '5-3' }
        }
      ]
    },
    {
      url: 'https://api.team-manager.gc.com/game-stream-processing/evt-multi-1/plays',
      data: {
        plays: [
          {
            inning: 1,
            half: 'Top',
            outs: 0,
            final_details: [{ template: 'Zack Castaneda singles to center field, Robb Talbott pitching' }],
            at_plate_details: [{ template: 'Ball 1' }, { template: 'Strike 1 looking' }]
          }
        ]
      }
    }
  ];

  // Schedule discovery captures teamName & seasonYear for team-eagles
  const sched = GCParser.extractScheduleFromPayloads(
    multiTeamPayloads,
    'https://web.gc.com/teams/team-eagles/schedule'
  );
  assert.equal(sched.teamName, 'Oakridge Eagles 14U');
  assert.equal(sched.seasonYear, 'Fall 2026');
  assert.equal(sched.games[0].teamName, 'Oakridge Eagles 14U');
  assert.equal(sched.games[0].seasonYear, 'Fall 2026');

  // Game parsing stamps team_name & season_year onto game, every PA, and every pitch
  const parsed = GCParser.parseGameChangerPayloads(multiTeamPayloads, {
    source_url: 'https://web.gc.com/teams/team-eagles/schedule/evt-multi-1',
    game_date: '2026-09-14'
  });
  assert.equal(parsed.game.team_name, 'Oakridge Eagles 14U');
  assert.equal(parsed.game.season_year, 'Fall 2026');
  assert.equal(parsed.plateAppearances[0].team_name, 'Oakridge Eagles 14U');
  assert.equal(parsed.plateAppearances[0].season_year, 'Fall 2026');
  assert.equal(parsed.pitches.length, 3);
  for (const p of parsed.pitches) {
    assert.equal(p.team_name, 'Oakridge Eagles 14U');
    assert.equal(p.season_year, 'Fall 2026');
  }

  // Box score rows also carry team_name & season_year
  const box = GCParser.normalizeBoxScoreRows(
    [{ player: 'Robb Talbott', IP: '1.0', '#P': 15, S: 10, SO: 2 }],
    { game_id: 'evt-multi-1', game_date: '2026-09-14', team_name: 'Oakridge Eagles 14U', season_year: 'Fall 2026' }
  );
  assert.equal(box[0].team_name, 'Oakridge Eagles 14U');
  assert.equal(box[0].season_year, 'Fall 2026');

  // Verify Google Sheets headers include team_name & season_year on all data tabs
  for (const tab of ['Games', 'Plate_Appearances', 'Pitches', 'Box_Score_Stats']) {
    assert.ok(SheetsOAuth.HEADERS[tab].includes('team_name'), `Missing team_name on ${tab}`);
    assert.ok(SheetsOAuth.HEADERS[tab].includes('season_year'), `Missing season_year on ${tab}`);
  }

  // Verify Pitcher_Summary & Batter_Summary separate the same player across two teams/seasons
  const pasTwoTeams = [
    ...parsed.plateAppearances,
    {
      ...parsed.plateAppearances[0],
      pa_id: 'evt-multi-2-PA-001',
      game_id: 'evt-multi-2',
      team_name: 'Westside Wolves 15U',
      season_year: 'Spring 2027'
    }
  ];
  const pitchesTwoTeams = [
    ...parsed.pitches,
    ...parsed.pitches.map((p, i) => ({
      ...p,
      pitch_id: `evt-multi-2-P-${i + 1}`,
      pa_id: 'evt-multi-2-PA-001',
      game_id: 'evt-multi-2',
      team_name: 'Westside Wolves 15U',
      season_year: 'Spring 2027'
    }))
  ];
  const summaries = SheetsOAuth.computeSummaryTables(pasTwoTeams, pitchesTwoTeams, []);
  assert.equal(summaries.pitcherTable.length, 3); // header + 2 separate (Team, Season-Year, Pitcher) rows
  assert.equal(summaries.batterTable.length, 3);  // header + 2 separate (Team, Season-Year, Batter) rows
  assert.equal(summaries.pitcherTable[0][0], 'Team');
  assert.equal(summaries.pitcherTable[0][1], 'Season-Year');
});



