/**
 * Realistic 3-game GameChanger Play-by-Play & Pitch-by-Pitch sample dataset
 * parsed through GCParser so users can explore the interactive dashboard
 * immediately before syncing their own games.
 */
(function (root) {
  'use strict';

  const SAMPLE_GAMES_TEXT = [
    {
      game_id: 'sample-2026-04-12-oakridge-westside',
      game_date: '2026-04-12',
      away_team: 'Oakridge Eagles',
      home_team: 'Westside Wolves',
      text: `
Top 1st
Pitcher: Dylan Brooks
Marcus Vance vs Dylan Brooks
Ball 1 Fastball 76 mph
Strike 1 looking Fastball 77 mph
Foul Slider 68 mph
Ball 2 Changeup 69 mph
In play, no out
Marcus Vance singles on a line drive to center field.
Caleb Ortiz vs Dylan Brooks
Strike 1 looking Fastball 78 mph
Strike 2 swinging Slider 67 mph
Ball 1 Fastball 77 mph
Strike 3 swinging Slider 68 mph
Caleb Ortiz strikes out swinging.
Liam Harper vs Dylan Brooks
Strike 1 swinging Fastball 78 mph
Ball 1 Changeup 70 mph
In play, run(s)
Liam Harper doubles on a fly ball to left-center field. Marcus Vance scores.
Noah Patel vs Dylan Brooks
Ball 1 Slider 67 mph
Strike 1 looking Fastball 76 mph
Foul Fastball 77 mph
In play, out(s)
Noah Patel grounds out to shortstop.
Owen Gallagher vs Dylan Brooks
Strike 1 looking Fastball 78 mph
Ball 1 Changeup 68 mph
Strike 2 looking Curveball 64 mph
Foul Fastball 77 mph
Ball 2 Slider 68 mph
In play, out(s)
Owen Gallagher flies out to right fielder.

Bottom 1st
Pitcher: Mateo Alvarez
Jaden Cole vs Mateo Alvarez
Strike 1 looking Fastball 81 mph
Ball 1 Curveball 67 mph
Strike 2 swinging Fastball 82 mph
Strike 3 looking Curveball 68 mph
Jaden Cole strikes out looking.
Trevor Kim vs Mateo Alvarez
Ball 1 Fastball 80 mph
Ball 2 Fastball 79 mph
Strike 1 looking Fastball 81 mph
Ball 3 Changeup 72 mph
Strike 2 swinging Fastball 82 mph
Ball 4 Fastball 80 mph
Trevor Kim walks.
Bryce Henderson vs Mateo Alvarez
Strike 1 swinging Fastball 81 mph
Foul Fastball 82 mph
In play, out(s)
Bryce Henderson grounds into a double play to second baseman.

Top 2nd
Ethan Morales vs Dylan Brooks
Ball 1 Fastball 76 mph
Strike 1 looking Fastball 77 mph
In play, no out
Ethan Morales singles on a ground ball to left field.
Sammy Cho vs Dylan Brooks
Strike 1 swinging Curveball 65 mph
Ball 1 Fastball 76 mph
Ball 2 Changeup 69 mph
In play, out(s)
Sammy Cho pops out to catcher.
Lucas Bennett vs Dylan Brooks
Strike 1 looking Fastball 77 mph
Foul Slider 68 mph
Strike 3 swinging Slider 67 mph
Lucas Bennett strikes out swinging.
Eli Ramirez vs Dylan Brooks
Ball 1 Fastball 76 mph
Strike 1 swinging Fastball 77 mph
In play, out(s)
Eli Ramirez grounds out to third baseman.

Bottom 2nd
Devon Park vs Mateo Alvarez
Strike 1 looking Fastball 81 mph
Ball 1 Curveball 67 mph
In play, no out
Devon Park doubles on a line drive to right field.
Gavin Torres vs Mateo Alvarez
Strike 1 swinging Fastball 82 mph
Foul Fastball 81 mph
Ball 1 Changeup 72 mph
In play, run(s)
Gavin Torres singles on a ground ball to center field. Devon Park scores.
Mason Reid vs Mateo Alvarez
Strike 1 looking Fastball 80 mph
Strike 2 swinging Curveball 68 mph
Foul Fastball 82 mph
Strike 3 swinging Fastball 83 mph
Mason Reid strikes out swinging.
Caden Ross vs Mateo Alvarez
Ball 1 Fastball 80 mph
Strike 1 looking Fastball 81 mph
In play, out(s)
Caden Ross flies out to left fielder.
Hunter Walsh vs Mateo Alvarez
Strike 1 looking Curveball 67 mph
Ball 1 Fastball 81 mph
In play, out(s)
Hunter Walsh lines out to shortstop.

Top 3rd
Marcus Vance vs Dylan Brooks
Ball 1 Fastball 75 mph
Ball 2 Slider 67 mph
Strike 1 looking Fastball 76 mph
In play, no out
Marcus Vance doubles on a line drive to right-center field.
Caleb Ortiz vs Dylan Brooks
Strike 1 looking Fastball 77 mph
Foul Fastball 76 mph
Ball 1 Changeup 69 mph
In play, run(s)
Caleb Ortiz singles on a line drive to left field. Marcus Vance scores.
Liam Harper vs Dylan Brooks
Ball 1 Curveball 64 mph
Strike 1 swinging Fastball 76 mph
Ball 2 Fastball 75 mph
In play, run(s)
Liam Harper homers on a fly ball to left field. Caleb Ortiz scores.
Pitching change: Riley Grant in at pitcher
Noah Patel vs Riley Grant
Strike 1 looking Fastball 74 mph
Ball 1 Curveball 63 mph
Strike 2 swinging Fastball 75 mph
Strike 3 swinging Curveball 62 mph
Noah Patel strikes out swinging.
Owen Gallagher vs Riley Grant
Ball 1 Fastball 74 mph
Strike 1 looking Fastball 74 mph
In play, out(s)
Owen Gallagher grounds out to first baseman.
Ethan Morales vs Riley Grant
Strike 1 looking Fastball 75 mph
In play, out(s)
Ethan Morales flies out to center fielder.

Bottom 3rd
Pitching change: Cooper Hayes in at pitcher
Jaden Cole vs Cooper Hayes
Ball 1 Fastball 74 mph
Strike 1 looking Fastball 75 mph
Foul Changeup 66 mph
In play, no out
Jaden Cole singles on a line drive to right field.
Trevor Kim vs Cooper Hayes
Strike 1 looking Fastball 74 mph
Ball 1 Changeup 66 mph
Strike 2 swinging Changeup 65 mph
In play, out(s)
Trevor Kim grounds out to shortstop.
Bryce Henderson vs Cooper Hayes
Ball 1 Fastball 75 mph
Strike 1 swinging Fastball 75 mph
Foul Fastball 74 mph
Ball 2 Curveball 63 mph
In play, run(s)
Bryce Henderson singles on a line drive to center field. Jaden Cole scores.
Devon Park vs Cooper Hayes
Strike 1 looking Fastball 74 mph
Strike 2 looking Curveball 63 mph
Strike 3 swinging Fastball 76 mph
Devon Park strikes out swinging.
Gavin Torres vs Cooper Hayes
Ball 1 Fastball 74 mph
In play, out(s)
Gavin Torres flies out to left fielder.
`
    },
    {
      game_id: 'sample-2026-04-16-riverhawks-oakridge',
      game_date: '2026-04-16',
      away_team: 'Bayview Riverhawks',
      home_team: 'Oakridge Eagles',
      text: `
Top 1st
Pitcher: Mateo Alvarez
Tyler Nguyen vs Mateo Alvarez
Strike 1 looking Fastball 81 mph
Ball 1 Curveball 68 mph
Strike 2 swinging Fastball 82 mph
Foul Fastball 81 mph
Strike 3 swinging Curveball 68 mph
Tyler Nguyen strikes out swinging.
Jordan Bell vs Mateo Alvarez
Ball 1 Fastball 80 mph
Strike 1 looking Fastball 81 mph
In play, no out
Jordan Bell singles on a ground ball to shortstop.
Blake Foster vs Mateo Alvarez
Strike 1 swinging Fastball 82 mph
Ball 1 Changeup 72 mph
Strike 2 looking Fastball 81 mph
In play, out(s)
Blake Foster flies out to center fielder.
Aiden Price vs Mateo Alvarez
Strike 1 looking Fastball 81 mph
Ball 1 Fastball 82 mph
In play, out(s)
Aiden Price grounds out to third baseman.

Bottom 1st
Pitcher: Cole Mercer
Marcus Vance vs Cole Mercer
Ball 1 Fastball 78 mph
Strike 1 looking Fastball 79 mph
Ball 2 Slider 69 mph
Foul Fastball 79 mph
Ball 3 Fastball 78 mph
Ball 4 Slider 68 mph
Marcus Vance walks.
Caleb Ortiz vs Cole Mercer
Strike 1 looking Fastball 79 mph
In play, no out
Caleb Ortiz doubles on a line drive to left field.
Liam Harper vs Cole Mercer
Ball 1 Slider 69 mph
Strike 1 swinging Fastball 80 mph
Foul Fastball 79 mph
In play, run(s)
Liam Harper singles on a line drive to center field. Marcus Vance scores. Caleb Ortiz scores.
Noah Patel vs Cole Mercer
Strike 1 looking Fastball 79 mph
Strike 2 swinging Slider 69 mph
Ball 1 Fastball 80 mph
Strike 3 swinging Slider 68 mph
Noah Patel strikes out swinging.
Owen Gallagher vs Cole Mercer
Ball 1 Fastball 78 mph
Strike 1 swinging Fastball 79 mph
In play, out(s)
Owen Gallagher lines out to second baseman.
Ethan Morales vs Cole Mercer
Strike 1 looking Fastball 78 mph
In play, out(s)
Ethan Morales grounds out to shortstop.

Top 2nd
Wyatt Myers vs Mateo Alvarez
Ball 1 Curveball 67 mph
Strike 1 looking Fastball 81 mph
Strike 2 swinging Fastball 82 mph
Strike 3 looking Fastball 82 mph
Wyatt Myers strikes out looking.
Logan Cruz vs Mateo Alvarez
Strike 1 looking Fastball 80 mph
In play, no out
Logan Cruz doubles on a fly ball to right-center field.
Chase Ward vs Mateo Alvarez
Ball 1 Fastball 81 mph
Strike 1 swinging Changeup 72 mph
Foul Fastball 81 mph
In play, run(s)
Chase Ward singles on a line drive to left field. Logan Cruz scores.
Nolan Diaz vs Mateo Alvarez
Strike 1 looking Curveball 67 mph
Strike 2 swinging Fastball 82 mph
In play, out(s)
Nolan Diaz pops out to first baseman.
Tyler Nguyen vs Mateo Alvarez
Ball 1 Fastball 81 mph
Strike 1 looking Fastball 81 mph
In play, out(s)
Tyler Nguyen grounds out to second baseman.

Bottom 2nd
Sammy Cho vs Cole Mercer
Ball 1 Fastball 78 mph
Strike 1 looking Fastball 78 mph
Ball 2 Changeup 70 mph
In play, no out
Sammy Cho singles on a line drive to right field.
Lucas Bennett vs Cole Mercer
Strike 1 looking Fastball 79 mph
Foul Fastball 79 mph
In play, out(s)
Lucas Bennett flies out to right fielder.
Eli Ramirez vs Cole Mercer
Ball 1 Slider 69 mph
Strike 1 swinging Fastball 79 mph
Ball 2 Fastball 78 mph
In play, no out
Eli Ramirez doubles on a line drive to left-center field.
Marcus Vance vs Cole Mercer
Strike 1 looking Fastball 79 mph
Ball 1 Slider 69 mph
In play, run(s)
Marcus Vance singles on a ground ball to center field. Sammy Cho scores. Eli Ramirez scores.
Caleb Ortiz vs Cole Mercer
Strike 1 swinging Fastball 79 mph
Ball 1 Changeup 70 mph
In play, out(s)
Caleb Ortiz grounds into a double play to shortstop.
`
    },
    {
      game_id: 'sample-2026-04-20-oakridge-summit',
      game_date: '2026-04-20',
      away_team: 'Oakridge Eagles',
      home_team: 'Summit Grizzlies',
      text: `
Top 1st
Pitcher: Drew Callahan
Marcus Vance vs Drew Callahan
Strike 1 looking Fastball 75 mph
Ball 1 Curveball 64 mph
Foul Fastball 75 mph
In play, no out
Marcus Vance singles on a ground ball to second baseman.
Caleb Ortiz vs Drew Callahan
Ball 1 Fastball 74 mph
Strike 1 looking Fastball 75 mph
Strike 2 swinging Curveball 64 mph
Foul Fastball 75 mph
In play, no out
Caleb Ortiz triples on a fly ball to right-center field. Marcus Vance scores.
Liam Harper vs Drew Callahan
Strike 1 looking Fastball 75 mph
Ball 1 Changeup 66 mph
In play, run(s)
Liam Harper hits a sacrifice fly to center fielder. Caleb Ortiz scores.
Noah Patel vs Drew Callahan
Ball 1 Fastball 74 mph
Ball 2 Curveball 63 mph
Strike 1 looking Fastball 75 mph
Ball 3 Fastball 74 mph
Ball 4 Fastball 73 mph
Noah Patel walks.
Owen Gallagher vs Drew Callahan
Strike 1 swinging Fastball 75 mph
Foul Fastball 75 mph
In play, out(s)
Owen Gallagher strikes out swinging.
Ethan Morales vs Drew Callahan
Strike 1 looking Curveball 64 mph
In play, out(s)
Ethan Morales grounds out to third baseman.

Bottom 1st
Pitcher: Cooper Hayes
Miles Carter vs Cooper Hayes
Strike 1 looking Fastball 75 mph
Ball 1 Changeup 66 mph
Strike 2 swinging Changeup 65 mph
Ball 2 Fastball 75 mph
Strike 3 swinging Changeup 66 mph
Miles Carter strikes out swinging.
Henry Shaw vs Cooper Hayes
Ball 1 Fastball 74 mph
Strike 1 looking Fastball 75 mph
In play, no out
Henry Shaw singles on a line drive to left field.
Leo Griffin vs Cooper Hayes
Strike 1 looking Fastball 75 mph
Foul Curveball 63 mph
In play, out(s)
Leo Griffin flies out to right fielder.
Jack Romero vs Cooper Hayes
Strike 1 swinging Fastball 75 mph
Ball 1 Curveball 63 mph
Strike 2 looking Fastball 76 mph
Strike 3 looking Curveball 63 mph
Jack Romero strikes out looking.

Top 2nd
Sammy Cho vs Drew Callahan
Ball 1 Fastball 74 mph
Strike 1 looking Fastball 75 mph
Foul Curveball 64 mph
Ball 2 Changeup 66 mph
In play, no out
Sammy Cho singles on a line drive to center field.
Lucas Bennett vs Drew Callahan
Strike 1 looking Fastball 74 mph
Ball 1 Fastball 74 mph
In play, out(s)
Lucas Bennett flies out to left fielder.
Eli Ramirez vs Drew Callahan
Ball 1 Curveball 64 mph
Strike 1 swinging Fastball 75 mph
In play, out(s)
Eli Ramirez grounds out to pitcher.
Marcus Vance vs Drew Callahan
Ball 1 Fastball 74 mph
Strike 1 looking Fastball 75 mph
In play, run(s)
Marcus Vance doubles on a line drive to left-center field. Sammy Cho scores.
Caleb Ortiz vs Drew Callahan
Strike 1 looking Fastball 75 mph
In play, out(s)
Caleb Ortiz pops out to shortstop.
`
    }
  ];

  function buildSampleDataset(parser) {
    const p = parser || root.GCParser;
    const games = [];
    const plateAppearances = [];
    const pitches = [];
    for (const item of SAMPLE_GAMES_TEXT) {
      const parsed = p.parsePlayByPlayText(item.text, {
        game_id: item.game_id,
        team_name: item.team_name || 'Oakridge Eagles',
        season_year: item.season_year || 'Spring 2026',
        game_date: item.game_date,
        away_team: item.away_team,
        home_team: item.home_team,
        source: 'sample-dataset'
      });
      if (parsed.game) games.push(parsed.game);
      plateAppearances.push(...parsed.plateAppearances);
      pitches.push(...parsed.pitches);
    }
    return { games, plateAppearances, pitches };
  }

  root.GCSampleData = {
    SAMPLE_GAMES_TEXT,
    buildSampleDataset
  };
})(typeof self !== 'undefined' ? self : this);
