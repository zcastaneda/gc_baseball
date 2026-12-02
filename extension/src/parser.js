/**
 * GameChanger Play-by-Play & Pitch-by-Pitch Parser + Analytics Engine
 *
 * Works in both browser (window.GCParser) and Node.js (module.exports).
 * Supports:
 *   1. Captured GameChanger web.gc.com / api.team-manager.gc.com JSON payloads
 *      (plays, events, rosters, lineups, game metadata)
 *   2. Rendered DOM text from the Plays tab or pasted GameChanger play-by-play text
 *   3. Normalized schema output for Google Sheets & Interactive Dashboard
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.GCParser = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SCHEMA_VERSION = '1.0.0';

  const PITCH_TYPES = [
    { pattern: /\b(4-?seam|four-?seam|fastball|fb|ff)\b/i, label: 'Fastball' },
    { pattern: /\b(2-?seam|two-?seam|sinker|si|ft)\b/i, label: 'Sinker' },
    { pattern: /\b(cutter|cut fastball|fc)\b/i, label: 'Cutter' },
    { pattern: /\b(curveball|curve|cb|cu|knuckle-?curve)\b/i, label: 'Curveball' },
    { pattern: /\b(slider|sl|sweeper)\b/i, label: 'Slider' },
    { pattern: /\b(changeup|change-?up|change|ch)\b/i, label: 'Changeup' },
    { pattern: /\b(splitter|split-?finger|fs)\b/i, label: 'Splitter' },
    { pattern: /\b(knuckleball|knuckle|kn)\b/i, label: 'Knuckleball' },
    { pattern: /\b(offspeed|breaking ball)\b/i, label: 'Breaking' }
  ];

  const HIT_LOCATIONS = [
    { pattern: /\bleft[- ]center\b/i, zone: 'LCF' },
    { pattern: /\bright[- ]center\b/i, zone: 'RCF' },
    { pattern: /\b(left field|left fielder|\blf\b)\b/i, zone: 'LF' },
    { pattern: /\b(center field|center fielder|\bcf\b)\b/i, zone: 'CF' },
    { pattern: /\b(right field|right fielder|\brf\b)\b/i, zone: 'RF' },
    { pattern: /\b(shortstop|\bss\b)\b/i, zone: 'SS' },
    { pattern: /\b(third base|third baseman|\b3b\b)\b/i, zone: '3B' },
    { pattern: /\b(second base|second baseman|\b2b\b)\b/i, zone: '2B' },
    { pattern: /\b(first base|first baseman|\b1b\b)\b/i, zone: '1B' },
    { pattern: /\b(pitcher|mound|\bp\b)\b/i, zone: 'P' },
    { pattern: /\b(catcher|home plate|\bc\b)\b/i, zone: 'C' }
  ];

  function slugify(str) {
    return String(str || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48);
  }

  function hashString(str) {
    let h = 2166136261;
    const s = String(str || '');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
  }

  function cleanText(str) {
    return String(str || '').replace(/\s+/g, ' ').trim();
  }

  function extractVelocity(text) {
    const m = String(text || '').match(/\b(\d{2,3}(?:\.\d)?)\s*mph\b/i);
    if (!m) return '';
    const v = parseFloat(m[1]);
    return v >= 30 && v <= 110 ? v : '';
  }

  function extractPitchType(text) {
    const s = String(text || '');
    for (const pt of PITCH_TYPES) {
      if (pt.pattern.test(s)) return pt.label;
    }
    return '';
  }

  function extractBattedBallType(text) {
    const s = String(text || '');
    if (/\b(line drive|hard ground|liner|lines out|lined)\b/i.test(s)) return 'LD';
    if (/\b(ground ball|grounds out|grounded|grounder|chopper|bunt)\b/i.test(s)) return 'GB';
    if (/\b(pop fly|pop-?up|pops out|popped|infield fly)\b/i.test(s)) return 'PU';
    if (/\b(fly ball|flies out|flied|deep fly|sacrifice fly|sac fly)\b/i.test(s)) return 'FB';
    return '';
  }

  function extractHitLocation(text) {
    const s = String(text || '');
    for (const loc of HIT_LOCATIONS) {
      if (loc.pattern.test(s)) return loc.zone;
    }
    return '';
  }

  /**
   * Detect whether a text string is a plate-appearance outcome sentence
   * (e.g. "Zack Castaneda strikes out swinging, Robb Talbott pitching")
   * rather than an individual pitch call (e.g. "Strike 1 swinging").
   */
  function isOutcomeSentence(text) {
    const s = cleanText(text);
    if (!s) return false;
    return (
      /\b(singles|singled|doubles|doubled|triples|tripled|homers|homered|hits a|walks|walked|intentionally walked|strikes out|struck out|called out on strikes|grounds out|grounded out|grounds into|flies out|flied out|flies into|lines out|lined out|lines into|pops out|popped out|fouls out|reaches on|reaches first|reaches safely|sacrifice fly|sacrifice bunt|sacrifices|fielder'?s choice|out at first|is out on|is out at|out on foul tip|is hit by pitch|hit by a pitch|double play|triple play|catcher'?s interference)\b/i.test(s) ||
      /,\s*[A-Z][a-zA-Z'’.-]+(?:\s+[A-Z][a-zA-Z'’.-]+){0,2}\s+pitching\b/i.test(s)
    );
  }

  /**
   * Extract a pitcher's real name from GameChanger descriptions such as
   * "Zack Castaneda strikes out swinging, Robb Talbott pitching".
   */
  function extractPitcherFromText(text) {
    const s = cleanText(text);
    if (!s) return '';
    const m =
      s.match(/,\s*([A-Z][a-zA-Z'’.-]+(?:\s+[A-Z][a-zA-Z'’.-]+){0,2})\s+pitching\b/i) ||
      s.match(/\bpitching\s*[:\-]\s*([A-Z][a-zA-Z'’.-]+(?:\s+[A-Z][a-zA-Z'’.-]+){0,2})\b/i) ||
      s.match(/\b([A-Z][a-zA-Z'’.-]+(?:\s+[A-Z][a-zA-Z'’.-]+){0,2})\s+(?:in at pitcher|now pitching|takes the mound)\b/i);
    if (!m) return '';
    const candidate = cleanText(m[1]);
    if (/^(home|away|unknown)\s+pitcher$/i.test(candidate)) return '';
    return candidate;
  }

  function isPlaceholderPitcher(name) {
    const s = cleanText(name);
    if (!s) return true;
    return /^(home|away|unknown)\s+pitcher$/i.test(s) || /\bpitcher$/i.test(s);
  }

  /**
   * Classify a single pitch description into normalized flags.
   */
  function classifyPitch(rawText, explicitType) {
    const rawClean = cleanText(rawText);
    const tRaw = cleanText(explicitType);

    // Never misclassify full PA outcome sentences (like "X strikes out swinging, Y pitching") as a single pitch
    if (!tRaw && isOutcomeSentence(rawClean)) return null;
    if (tRaw && isOutcomeSentence(tRaw)) return null;

    // Strip leading bullets, pitch numbers, or count prefixes like "• Ball 1", "1-2: Foul", "Pitch 3: Strike 1"
    const s = rawClean
      .replace(/^(?:[•·\-–—*]+\s*|pitch\s+\d+[:\s-]+|\d+\s*-\s*\d+[:\s-]+|\d+[.)]\s+)/i, '')
      .toLowerCase();
    const t = tRaw.toLowerCase();
    const combined = `${t} ${s}`.trim();

    if (!combined) return null;

    let result = null;
    let isBall = false;
    let isStrike = false;
    let isSwing = false;
    let isWhiff = false;
    let isFoul = false;
    let isInPlay = false;

    if (/\b(hit by pitch|hit_by_pitch|hbp)\b/.test(combined)) {
      result = 'Hit By Pitch';
      isBall = true;
    } else if (/\b(intentional ball|intentional_ball|ibb)\b/.test(combined)) {
      result = 'Intentional Ball';
      isBall = true;
    } else if (/\b(pitchout|pitch_out|pitch out)\b/.test(combined)) {
      result = 'Ball';
      isBall = true;
    } else if (/\b(in play|in_play|ball_in_play|ball in play|bip)\b/.test(combined) || s === 'ip' || t === 'ip') {
      result = 'In Play';
      isStrike = true;
      isSwing = true;
      isInPlay = true;
    } else if (/\b(foul tip|foul_tip)\b/.test(combined)) {
      result = 'Foul Tip';
      isStrike = true;
      isSwing = true;
      isFoul = true;
    } else if (/\b(foul bunt|foul_bunt|bunt foul)\b/.test(combined)) {
      result = 'Foul Bunt';
      isStrike = true;
      isSwing = true;
      isFoul = true;
    } else if (/\b(foul|foul_ball)\b/.test(combined) || s === 'f' || t === 'f') {
      result = 'Foul';
      isStrike = true;
      isSwing = true;
      isFoul = true;
    } else if (/\b(strike_swinging|swinging_strike|swing_and_miss|swinging strike|strike\s*\d*\s*swinging|swings and misses|missed bunt|swinging|whiff)\b/.test(combined) || s === 'ss' || t === 'ss') {
      result = 'Swinging Strike';
      isStrike = true;
      isSwing = true;
      isWhiff = true;
    } else if (/\b(strike_looking|called_strike|called strike|strike\s*\d*\s*looking|looking)\b/.test(combined) || s === 'cs' || t === 'cs') {
      result = 'Called Strike';
      isStrike = true;
    } else if (/^strike(\s+\d+)?\b/.test(s) || t === 'strike' || s === 's' || t === 's') {
      result = 'Called Strike';
      isStrike = true;
    } else if (/^ball(\s+\d+)?\b/.test(s) || t === 'ball' || s === 'b' || t === 'b' || /\b(ball\s*[1-4]|wild pitch|passed ball)\b/.test(combined)) {
      if (/\b(wild pitch|passed ball)\b/.test(combined) && !/\bball\s*[1-4]\b/.test(combined)) {
        return null;
      }
      result = 'Ball';
      isBall = true;
    } else {
      return null;
    }

    return {
      pitch_result: result,
      is_strike: isStrike,
      is_ball: isBall,
      is_swing: isSwing,
      is_whiff: isWhiff,
      is_foul: isFoul,
      is_in_play: isInPlay,
      pitch_type: extractPitchType(rawText),
      velocity_mph: extractVelocity(rawText)
    };
  }

  /**
   * Classify a plate appearance outcome from its narrative description.
   */
  function classifyOutcome(text) {
    const s = cleanText(text);
    const low = s.toLowerCase();

    if (/\b(home run|homers|homered|grand slam|inside-the-park home run)\b/.test(low)) {
      return { outcome: 'Home Run', category: 'HR', isAB: true, isHit: true, bases: 4, outsAdded: 0 };
    }
    if (/\b(triples|tripled|triple)\b/.test(low)) {
      return { outcome: 'Triple', category: '3B', isAB: true, isHit: true, bases: 3, outsAdded: 0 };
    }
    if (/\b(doubles|doubled|double)\b/.test(low) && !/\bdouble play\b/.test(low)) {
      return { outcome: 'Double', category: '2B', isAB: true, isHit: true, bases: 2, outsAdded: 0 };
    }
    if (/\b(singles|singled|single)\b/.test(low)) {
      return { outcome: 'Single', category: '1B', isAB: true, isHit: true, bases: 1, outsAdded: 0 };
    }
    if (/\b(walks|walked|base on balls|intentional walk|intentionally walked)\b/.test(low)) {
      return { outcome: 'Walk', category: 'BB', isAB: false, isHit: false, bases: 0, outsAdded: 0 };
    }
    if (/\b(hit by pitch|hit by a pitch|hbp)\b/.test(low)) {
      return { outcome: 'Hit By Pitch', category: 'HBP', isAB: false, isHit: false, bases: 0, outsAdded: 0 };
    }
    if (/\b(strikes out looking|struck out looking|called out on strikes)\b/.test(low)) {
      return { outcome: 'Strikeout Looking', category: 'K', isAB: true, isHit: false, bases: 0, outsAdded: 1 };
    }
    if (/\b(out on foul tip|foul tip.*out)\b/.test(low)) {
      return { outcome: 'Strikeout (Foul Tip)', category: 'K', isAB: true, isHit: false, bases: 0, outsAdded: 1 };
    }
    if (/\b(strikes out|struck out|strikeout)\b/.test(low)) {
      const dropped = /\breaches\b/.test(low);
      return { outcome: dropped ? 'Dropped 3rd Strike' : 'Strikeout Swinging', category: 'K', isAB: true, isHit: false, bases: 0, outsAdded: dropped ? 0 : 1 };
    }
    if (/\b(sacrifice fly|sac fly|hits a sacrifice fly)\b/.test(low)) {
      return { outcome: 'Sacrifice Fly', category: 'SF', isAB: false, isHit: false, bases: 0, outsAdded: 1 };
    }
    if (/\b(sacrifice bunt|sac bunt|sacrifices)\b/.test(low)) {
      return { outcome: 'Sacrifice Bunt', category: 'SH', isAB: false, isHit: false, bases: 0, outsAdded: 1 };
    }
    if (/\b(double play|grounds into a double play|lines into a double play)\b/.test(low)) {
      return { outcome: 'Double Play', category: 'OUT', isAB: true, isHit: false, bases: 0, outsAdded: 2 };
    }
    if (/\b(reaches on an error|reached on an error|reaches on error|on an error by)\b/.test(low)) {
      return { outcome: 'Reached on Error', category: 'ROE', isAB: true, isHit: false, bases: 0, outsAdded: 0 };
    }
    if (/\b(fielder'?s choice|reaches on a fielder)\b/.test(low)) {
      return { outcome: "Fielder's Choice", category: 'FC', isAB: true, isHit: false, bases: 0, outsAdded: 1 };
    }
    if (/\b(grounds out|grounded out)\b/.test(low)) {
      return { outcome: 'Groundout', category: 'OUT', isAB: true, isHit: false, bases: 0, outsAdded: 1 };
    }
    if (/\b(flies out|flied out)\b/.test(low)) {
      return { outcome: 'Flyout', category: 'OUT', isAB: true, isHit: false, bases: 0, outsAdded: 1 };
    }
    if (/\b(lines out|lined out)\b/.test(low)) {
      return { outcome: 'Lineout', category: 'OUT', isAB: true, isHit: false, bases: 0, outsAdded: 1 };
    }
    if (/\b(pops out|popped out|infield fly)\b/.test(low)) {
      return { outcome: 'Popout', category: 'OUT', isAB: true, isHit: false, bases: 0, outsAdded: 1 };
    }
    if (/\b(out at first|is out|fouls out|out on)\b/.test(low)) {
      return { outcome: 'Out', category: 'OUT', isAB: true, isHit: false, bases: 0, outsAdded: 1 };
    }
    if (/\b(catcher'?s interference)\b/.test(low)) {
      return { outcome: 'Catcher Interference', category: 'CI', isAB: false, isHit: false, bases: 0, outsAdded: 0 };
    }
    return { outcome: 'In Play / Other', category: 'OTHER', isAB: false, isHit: false, bases: 0, outsAdded: 0 };
  }

  function extractBatterName(line) {
    const s = cleanText(line);
    // Common GC pattern: "First Last singles on...", "#12 First Last walks", "J. Smith grounds out..."
    const m = s.match(/^(?:#\d+\s+)?([A-Z][a-zA-Z'’.-]+(?:\s+[A-Z][a-zA-Z'’.-]+){0,2})\s+(?:singles|singled|doubles|doubled|triples|tripled|homers|homered|hits a|walks|walked|is hit by|hit by|strikes out|struck out|grounds out|grounded out|grounds into|flies out|flied out|lines out|lined out|lines into|pops out|popped out|reaches|reached|sacrifices|bunts|fouls out|is called out|is out)\b/);
    if (m) return cleanText(m[1]);
    return '';
  }

  function countRunsInDescription(text) {
    const s = String(text || '');
    const explicit = s.match(/\b(\d+)\s+runs?\s+score/i);
    if (explicit) return parseInt(explicit[1], 10);
    const matches = s.match(/\bscores\b/gi);
    let runs = matches ? matches.length : 0;
    if (/\b(homers|home run|grand slam)\b/i.test(s)) {
      if (/\bgrand slam\b/i.test(s)) return Math.max(4, runs);
      runs = Math.max(1, runs + (/\bscores\b/i.test(s) ? 1 : 0));
    }
    return runs;
  }

  /**
   * Resolve GameChanger ${uuid} template placeholders using a player lookup map.
   */
  function resolveTemplate(str, playerMap) {
    if (!str || typeof str !== 'string') return '';
    return str.replace(/\$\{([a-zA-Z0-9_-]+)\}/g, function (_, id) {
      if (playerMap && playerMap[id]) return playerMap[id];
      return id.slice(0, 8);
    });
  }

  /**
   * Build a playerId -> "First Last" dictionary by recursively scanning JSON payloads.
   */
  function buildPlayerMap(payloads) {
    const map = {};
    const visited = new Set();

    function walk(node, depth) {
      if (!node || typeof node !== 'object' || depth > 8 || visited.has(node)) return;
      visited.add(node);

      if (Array.isArray(node)) {
        for (const item of node) walk(item, depth + 1);
        return;
      }

      // Direct player object shapes seen in GC payloads
      const id = node.id || node.player_id || node.uuid;
      const first = node.first_name || node.firstName;
      const last = node.last_name || node.lastName;
      const full = node.full_name || node.fullName || (first || last ? cleanText(`${first || ''} ${last || ''}`) : '');

      if (id && full && typeof id === 'string' && full.length > 1) {
        map[id] = full;
      }

      // Keyed dictionary like players: { "uuid": { first_name, last_name } }
      for (const [k, v] of Object.entries(node)) {
        if (v && typeof v === 'object' && !Array.isArray(v)) {
          const vf = v.first_name || v.firstName;
          const vl = v.last_name || v.lastName;
          if ((vf || vl) && k.length >= 6) {
            map[k] = cleanText(`${vf || ''} ${vl || ''}`);
          }
        }
        walk(v, depth + 1);
      }
    }

    for (const p of payloads || []) {
      walk(p && p.data !== undefined ? p.data : p, 0);
    }
    return map;
  }

  /**
   * Normalize a season name and year into a consistent "Season YYYY" label (e.g. "Fall 2026"),
   * falling back to the 4-digit year from game_date if no season name is present.
   */
  function formatSeasonYear(seasonName, seasonYear, fallbackDateStr) {
    const rawName = cleanText(seasonName);
    const rawYear = cleanText(seasonYear);

    let seasonWord = '';
    let yearStr = '';

    const combined = `${rawName} ${rawYear}`.trim();
    const sMatch = combined.match(/\b(spring|summer|fall|autumn|winter)\b/i);
    if (sMatch) {
      const w = sMatch[1].toLowerCase();
      seasonWord = w === 'autumn' ? 'Fall' : (w.charAt(0).toUpperCase() + w.slice(1));
    }

    const yMatch = rawYear.match(/\b(20\d{2}|19\d{2})\b/) || rawName.match(/\b(20\d{2}|19\d{2})\b/);
    if (yMatch) {
      yearStr = yMatch[1];
    } else if (fallbackDateStr) {
      const fdMatch = String(fallbackDateStr).match(/\b(20\d{2}|19\d{2})\b/);
      if (fdMatch) yearStr = fdMatch[1];
    }

    if (seasonWord && yearStr) return `${seasonWord} ${yearStr}`;
    if (rawName && /\b20\d{2}\b/.test(rawName)) return rawName;
    if (yearStr) return yearStr;
    if (seasonWord) return seasonWord;
    return '';
  }

  /**
   * Extract the active GameChanger team name and season-year from intercepted /teams, /me/teams,
   * /schedule, or game payloads, matched to the team ID in the active URL when available.
   */
  function extractTeamSeasonFromPayloads(payloads, context) {
    const ctx = context || {};
    const urlStr = String(ctx.source_url || ctx.url || '');
    const urlTeamMatch = urlStr.match(/\/teams\/([a-zA-Z0-9_-]+)/);
    const targetTeamId = cleanText(ctx.team_id || (urlTeamMatch ? urlTeamMatch[1] : ''));

    let bestTeamName = '';
    let bestSeasonName = '';
    let bestSeasonYear = '';
    let bestScore = -1;

    function considerTeamObj(obj, sourceUrl) {
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
      const objId = cleanText(obj.id || obj.team_id || '');
      const objName = cleanText(obj.name || obj.team_name || obj.display_name || '');
      const objSeason = cleanText(obj.season_name || obj.season || '');
      const objYear = cleanText(obj.season_year || obj.year || '');

      if (!objName && !objSeason && !objYear) return;

      // Require team-like fields or a /teams endpoint so player/event objects don't hijack team_name
      const isTeamEndpoint = /\/teams(?:\/[^/]+)?(?:\?|$)/i.test(sourceUrl) || /\/me\/teams\b/i.test(sourceUrl);
      const looksLikeTeam = Boolean(
        objSeason || objYear || obj.sport || obj.ngb || obj.age_group || obj.competition_level || obj.team_name || isTeamEndpoint
      );
      if (!looksLikeTeam) return;
      // Exclude player objects that happen to live under /teams/<id>/players
      if (/\/players\b|\/roster\b/i.test(sourceUrl) && (obj.first_name || obj.last_name)) return;

      let score = 0;
      if (targetTeamId && objId && objId === targetTeamId) score += 100;
      else if (targetTeamId && new RegExp(`/teams/${targetTeamId}(?:\\?|$|/)`, 'i').test(sourceUrl)) score += 60;
      else if (isTeamEndpoint) score += 20;
      if (objName) score += 10;
      if (objSeason) score += 8;
      if (objYear) score += 8;

      if (score > bestScore) {
        bestScore = score;
        if (objName) bestTeamName = objName;
        if (objSeason) bestSeasonName = objSeason;
        if (objYear) bestSeasonYear = objYear;
      } else if (score === bestScore) {
        if (!bestTeamName && objName) bestTeamName = objName;
        if (!bestSeasonName && objSeason) bestSeasonName = objSeason;
        if (!bestSeasonYear && objYear) bestSeasonYear = objYear;
      }
    }

    for (const entry of payloads || []) {
      const u = String((entry && entry.url) || '');
      const d = entry && entry.data !== undefined ? entry.data : entry;
      if (!d || typeof d !== 'object') continue;

      if (Array.isArray(d)) {
        for (const item of d) {
          considerTeamObj(item, u);
          if (item && item.team) considerTeamObj(item.team, u);
          if (item && item.own_team) considerTeamObj(item.own_team, u);
        }
      } else {
        considerTeamObj(d, u);
        if (d.team) considerTeamObj(d.team, u);
        if (d.own_team) considerTeamObj(d.own_team, u);
        if (Array.isArray(d.teams)) {
          for (const t of d.teams) considerTeamObj(t, u);
        }
      }
    }

    const teamName = cleanText(bestTeamName || ctx.team_name || '');
    const seasonYear = formatSeasonYear(
      bestSeasonName || ctx.season_name || ctx.season_year || '',
      bestSeasonYear || ctx.season_year || '',
      ctx.game_date || ''
    );

    return {
      team_id: targetTeamId,
      team_name: teamName,
      season_year: seasonYear
    };
  }

  /**
   * Stamp consistent team_name and season_year onto a game bundle and every child record
   * (plateAppearances, pitches, boxScoreStats) so multi-team / multi-season pulls stay separated.
   */
  function stampTeamAndSeason(bundle, teamName, seasonYear) {
    if (!bundle || typeof bundle !== 'object') return bundle;
    const g = bundle.game || null;
    const resolvedTeam = cleanText(
      teamName ||
      (g && g.team_name) ||
      (g && g.home_team && !/^home(?:\s+team)?$/i.test(g.home_team) ? g.home_team : '') ||
      (g && g.away_team && !/^away(?:\s+team)?$/i.test(g.away_team) ? g.away_team : '')
    );
    const resolvedSeason = formatSeasonYear(
      seasonYear || (g && g.season_year) || '',
      seasonYear || (g && g.season_year) || '',
      (g && g.game_date) || ''
    );

    if (g) {
      g.team_name = resolvedTeam;
      g.season_year = resolvedSeason;
    }
    if (Array.isArray(bundle.plateAppearances)) {
      for (const pa of bundle.plateAppearances) {
        if (pa && typeof pa === 'object') {
          pa.team_name = resolvedTeam;
          pa.season_year = resolvedSeason;
        }
      }
    }
    if (Array.isArray(bundle.pitches)) {
      for (const p of bundle.pitches) {
        if (p && typeof p === 'object') {
          p.team_name = resolvedTeam;
          p.season_year = resolvedSeason;
        }
      }
    }
    if (Array.isArray(bundle.boxScoreStats)) {
      for (const row of bundle.boxScoreStats) {
        if (row && typeof row === 'object') {
          row.team_name = resolvedTeam;
          row.season_year = resolvedSeason;
        }
      }
    }
    return bundle;
  }

  /**
   * Parse GameChanger's captured JSON network payloads into normalized tables.
   */
  function parseGameChangerPayloads(payloads, context) {
    const ctx = context || {};
    const playerMap = buildPlayerMap(payloads);

    let gameId = ctx.game_id || '';
    let awayTeam = ctx.away_team || 'Away';
    let homeTeam = ctx.home_team || 'Home';
    let gameDate = ctx.game_date || new Date().toISOString().slice(0, 10);
    let sourceUrl = ctx.source_url || '';

    // Extract game metadata from any payload
    for (const entry of payloads || []) {
      const url = String(entry.url || '');
      const data = entry.data || entry;

      if (!gameId) {
        const gm = url.match(/(?:games|game-stream-processing|game-streams|events)\/([a-zA-Z0-9_-]{8,})/);
        if (gm) gameId = gm[1];
      }
      if (data && typeof data === 'object') {
        if (!gameId && (data.game_id || data.game_stream_id || data.id) && !/\/teams(?:\/[^/]+)?(?:\?|$)/i.test(url)) {
          const candidate = String(data.game_id || data.game_stream_id || data.id);
          if (candidate.length >= 8) gameId = candidate;
        }
        if (data.away_team && data.away_team.name) awayTeam = data.away_team.name;
        if (data.home_team && data.home_team.name) homeTeam = data.home_team.name;
        if (data.opponent_team && data.opponent_team.name && awayTeam === 'Away') {
          awayTeam = data.opponent_team.name;
        }
        if (data.start_ts || data.game_date || data.date) {
          const rawD = data.start_ts || data.game_date || data.date;
          const parsedD = new Date(rawD);
          if (!isNaN(parsedD.getTime())) gameDate = parsedD.toISOString().slice(0, 10);
        }
      }
    }

    if (!gameId) {
      gameId = `gc-${slugify(awayTeam)}-${slugify(homeTeam)}-${gameDate}-${hashString(sourceUrl || Date.now())}`;
    }

    const teamSeason = extractTeamSeasonFromPayloads(payloads, {
      ...ctx,
      source_url: sourceUrl,
      game_date: gameDate
    });

    function isScheduleLikePayload(url, data) {
      if (/\/teams\/[^/]+\/schedule\b/i.test(url)) return true;
      const arr = Array.isArray(data) ? data : (data && Array.isArray(data.events) ? data.events : null);
      if (arr && arr.length > 0 && arr.every((item) => item && typeof item === 'object' && (item.pregame_data || (item.event && item.event.event_type)))) {
        return true;
      }
      return false;
    }

    // Strategy A: Evaluate ALL structured "plays" JSON payloads and pick the richest one
    let bestPlays = null;
    // Strategy B: Evaluate ALL raw "events" JSON streams (excluding team schedule endpoints) and pick the richest one
    let bestEvents = null;

    const baseMeta = {
      gameId,
      gameDate,
      awayTeam,
      homeTeam,
      teamName: teamSeason.team_name,
      seasonYear: teamSeason.season_year,
      sourceUrl
    };

    for (const p of payloads || []) {
      const u = String(p && p.url || '');
      const d = p && p.data !== undefined ? p.data : p;
      if (!d || typeof d !== 'object') continue;
      if (isScheduleLikePayload(u, d)) continue;

      const looksLikePlays =
        /\/plays(\?|$|\/)/i.test(u) ||
        Array.isArray(d.plays) ||
        (Array.isArray(d) && d.length > 0 && d[0] && (d[0].final_details || d[0].at_plate_details || d[0].messages || d[0].at_bat_details));

      if (looksLikePlays) {
        const parsed = normalizePlaysJSON(d, playerMap, baseMeta);
        if (
          parsed &&
          (!bestPlays ||
            parsed.pitches.length > bestPlays.pitches.length ||
            (parsed.pitches.length === bestPlays.pitches.length && parsed.plateAppearances.length > bestPlays.plateAppearances.length))
        ) {
          bestPlays = parsed;
        }
      }

      const arr = Array.isArray(d) ? d : (Array.isArray(d.events) ? d.events : null);
      const looksLikeEvents =
        arr &&
        arr.length > 0 &&
        (/\/(?:game-streams|game-stream-processing)\/[^/]+\/events(\?|$|\/)/i.test(u) ||
          (/\/events(\?|$|\/)/i.test(u) && !/\/teams\//i.test(u)) ||
          arr.some((e) => e && typeof e === 'object' && (e.event_data !== undefined || e.code || (e.attributes && (e.attributes.pitch_result || e.attributes.code)))));

      if (looksLikeEvents) {
        const parsed = normalizeEventsJSON(d, playerMap, baseMeta);
        if (
          parsed &&
          (!bestEvents ||
            parsed.pitches.length > bestEvents.pitches.length ||
            (parsed.pitches.length === bestEvents.pitches.length && parsed.plateAppearances.length > bestEvents.plateAppearances.length))
        ) {
          bestEvents = parsed;
        }
      }
    }

    function enrichWithPlaysMetadata(eventsRes, playsRes) {
      if (!eventsRes || !playsRes || !playsRes.plateAppearances.length) return eventsRes;
      const halfPitcherMap = {};
      for (const pa of playsRes.plateAppearances) {
        if (pa.pitcher && !isPlaceholderPitcher(pa.pitcher)) {
          const key = `${pa.inning}-${pa.half}`;
          if (!halfPitcherMap[key]) halfPitcherMap[key] = pa.pitcher;
          if (!halfPitcherMap[pa.half]) halfPitcherMap[pa.half] = pa.pitcher;
        }
      }

      const samePaCount = eventsRes.plateAppearances.length === playsRes.plateAppearances.length;
      const paOverrideById = {};
      if (samePaCount) {
        for (let i = 0; i < eventsRes.plateAppearances.length; i++) {
          const epa = eventsRes.plateAppearances[i];
          const ppa = playsRes.plateAppearances[i];
          if (ppa.pitcher && !isPlaceholderPitcher(ppa.pitcher) && isPlaceholderPitcher(epa.pitcher)) {
            epa.pitcher = ppa.pitcher;
          }
          if (ppa.batter && ppa.batter !== 'Unknown Batter' && (!epa.batter || epa.batter === 'Unknown Batter')) {
            epa.batter = ppa.batter;
          }
          if (ppa.description && (!epa.description || epa.description.length < ppa.description.length)) {
            epa.description = ppa.description;
          }
          paOverrideById[epa.pa_id] = { pitcher: epa.pitcher, batter: epa.batter };
        }
      } else {
        for (const epa of eventsRes.plateAppearances) {
          if (isPlaceholderPitcher(epa.pitcher)) {
            const found = halfPitcherMap[`${epa.inning}-${epa.half}`] || halfPitcherMap[epa.half];
            if (found) epa.pitcher = found;
          }
          paOverrideById[epa.pa_id] = { pitcher: epa.pitcher, batter: epa.batter };
        }
      }

      for (const pitch of eventsRes.pitches) {
        const ov = paOverrideById[pitch.pa_id];
        if (ov) {
          if (ov.pitcher && !isPlaceholderPitcher(ov.pitcher) && isPlaceholderPitcher(pitch.pitcher)) {
            pitch.pitcher = ov.pitcher;
          }
          if (ov.batter && ov.batter !== 'Unknown Batter' && (!pitch.batter || pitch.batter === 'Unknown Batter')) {
            pitch.batter = ov.batter;
          }
        } else if (isPlaceholderPitcher(pitch.pitcher)) {
          const found = halfPitcherMap[`${pitch.inning}-${pitch.half}`] || halfPitcherMap[pitch.half];
          if (found) pitch.pitcher = found;
        }
      }

      if (playsRes.game && eventsRes.game) {
        if (!eventsRes.game.away_score && playsRes.game.away_score) eventsRes.game.away_score = playsRes.game.away_score;
        if (!eventsRes.game.home_score && playsRes.game.home_score) eventsRes.game.home_score = playsRes.game.home_score;
      }
      return eventsRes;
    }

    // Prefer whichever source captured the most real pitches (never drop /events pitches if /plays lacked them!)
    const playsPitchCount = bestPlays ? bestPlays.pitches.length : 0;
    const eventsPitchCount = bestEvents ? bestEvents.pitches.length : 0;

    let chosen = null;
    if (eventsPitchCount > playsPitchCount && eventsPitchCount > 0) {
      if (bestPlays && bestPlays.plateAppearances.length > 0 && bestEvents.plateAppearances.length === 0) {
        bestPlays.pitches = bestEvents.pitches;
        bestPlays.game.total_pitches = bestEvents.pitches.length;
        chosen = bestPlays;
      } else {
        chosen = enrichWithPlaysMetadata(bestEvents, bestPlays);
      }
    } else if (bestPlays && playsPitchCount > 0) {
      chosen = bestPlays;
    } else if (bestPlays && bestPlays.plateAppearances.length > 0) {
      chosen = bestPlays;
    } else if (bestEvents && bestEvents.plateAppearances.length > 0) {
      chosen = bestEvents;
    }

    if (chosen) {
      return stampTeamAndSeason(chosen, teamSeason.team_name, teamSeason.season_year);
    }

    return {
      schemaVersion: SCHEMA_VERSION,
      game: null,
      plateAppearances: [],
      pitches: [],
      playerMap
    };
  }

  function resolveStepTextAndType(step, playerMap) {
    const stepObj = typeof step === 'object' && step ? step : null;
    const stepText = typeof step === 'string'
      ? resolveTemplate(step, playerMap)
      : resolveTemplate(
          stepObj
            ? (stepObj.template || stepObj.text || stepObj.message || stepObj.description ||
               stepObj.detail || stepObj.label || stepObj.pitch_result || stepObj.result || stepObj.call ||
               stepObj.pitch_call || stepObj.pitch_outcome || stepObj.code || stepObj.value || '')
            : '',
          playerMap
        );
    const stepType = stepObj
      ? String(stepObj.pitch_result || stepObj.pitch_call || stepObj.call || stepObj.type || stepObj.result || stepObj.code || '')
      : '';
    return { stepObj, stepText, stepType };
  }

  function isRealPitchStep(step, playerMap) {
    const { stepText, stepType } = resolveStepTextAndType(step, playerMap);
    // Reject full PA outcome sentences like "Zack Castaneda strikes out swinging, Robb Talbott pitching"
    if (isOutcomeSentence(stepText)) return false;
    return Boolean(classifyPitch(stepText, stepType));
  }

  function extractPitchStepsFromPlay(play, playerMap) {
    const nested = play.play_data || play.data || play.attributes || {};
    const namedCandidates = [
      play.at_plate_details,
      play.atPlateDetails,
      play.at_bat_details,
      play.atBatDetails,
      play.pitches,
      play.pitch_events,
      play.pitchEvents,
      play.pitch_sequence,
      play.pitchSequence,
      play.pitch_details,
      play.pitchDetails,
      play.pitch_by_pitch,
      play.pitchByPitch,
      play.sequence,
      play.sub_plays,
      play.subPlays,
      play.play_details,
      play.details,
      play.messages,
      play.events,
      play.steps,
      play.actions,
      nested.at_plate_details,
      nested.pitches,
      nested.messages,
      nested.events
    ];

    const ignoredKeys = new Set([
      'final_details', 'runners', 'base_runners', 'fielders', 'substitutions',
      'errors', 'participants', 'player_ids', 'tags'
    ]);
    const extraCandidates = [];
    for (const [k, v] of Object.entries(play)) {
      if (ignoredKeys.has(k)) continue;
      if (Array.isArray(v) && v.length > 0 && !namedCandidates.includes(v)) {
        extraCandidates.push(v);
      }
    }

    let bestSteps = [];
    let bestScore = 0;

    for (const c of [...namedCandidates, ...extraCandidates]) {
      let arr = null;
      if (Array.isArray(c) && c.length > 0) {
        arr = c;
      } else if (typeof c === 'string' && c.trim() && !isOutcomeSentence(c)) {
        arr = c.split(/[,;|]+/).map((s) => s.trim()).filter(Boolean);
      }
      if (!arr || !arr.length) continue;

      const validPitches = arr.filter((step) => isRealPitchStep(step, playerMap));
      if (validPitches.length > bestScore) {
        bestScore = validPitches.length;
        bestSteps = validPitches;
      }
    }

    if (bestSteps.length > 0) return bestSteps;

    // Only check final_details if it contains non-outcome individual pitch calls (never outcome sentences!)
    if (Array.isArray(play.final_details) && play.final_details.length > 1) {
      const pitchLike = play.final_details.filter((d) => isRealPitchStep(d, playerMap));
      if (pitchLike.length > 0) return pitchLike;
    }

    return [];
  }

  function normalizePlaysJSON(data, playerMap, meta) {
    const rawPlays = Array.isArray(data) ? data : (data.plays || []);
    const plateAppearances = [];
    const pitches = [];
    const paPitchBuckets = [];

    let paIndex = 0;
    let scoreAway = 0;
    let scoreHome = 0;
    let realPitchStepsCount = 0;
    let currentPitcherByHalf = { Top: 'Home Pitcher', Bottom: 'Away Pitcher' };
    const seenRealPitcherByHalf = { Top: false, Bottom: false };

    for (const play of rawPlays) {
      if (!play || typeof play !== 'object') continue;

      const inning = Number(play.inning || play.inning_number || 1);
      const rawHalf = String(play.half || play.inning_half || (play.top_of_inning === false ? 'Bottom' : 'Top'));
      const half = /bot/i.test(rawHalf) ? 'Bottom' : 'Top';

      const battingTeam = half === 'Top' ? meta.awayTeam : meta.homeTeam;
      const fieldingTeam = half === 'Top' ? meta.homeTeam : meta.awayTeam;

      const header = resolveTemplate(
        play.name_template || play.header || play.batter_name || '',
        playerMap
      );
      const finalDetails = Array.isArray(play.final_details)
        ? play.final_details.map((d) => resolveTemplate(typeof d === 'string' ? d : (d.template || d.text || d.message || ''), playerMap)).join(' ')
        : resolveTemplate(play.description || play.outcome_text || '', playerMap);

      const combinedDesc = cleanText(finalDetails || header);
      if (!combinedDesc) continue;

      const rawSteps = extractPitchStepsFromPlay(play, playerMap);

      // Pitching change notice inside play stream
      if (/pitching change|in at pitcher|relieves/i.test(combinedDesc) && rawSteps.length === 0 && !isOutcomeSentence(combinedDesc)) {
        const detected = extractPitcherFromText(combinedDesc);
        if (detected) {
          currentPitcherByHalf[half] = detected;
          seenRealPitcherByHalf[half] = true;
        }
        continue;
      }

      const batter =
        (play.batter_id && playerMap[play.batter_id]) ||
        play.batter ||
        extractBatterName(combinedDesc) ||
        extractBatterName(header) ||
        'Unknown Batter';

      const explicitPitcher =
        (play.pitcher_id && playerMap[play.pitcher_id]) ||
        play.pitcher ||
        extractPitcherFromText(combinedDesc) ||
        extractPitcherFromText(header) ||
        '';

      if (explicitPitcher && !isPlaceholderPitcher(explicitPitcher)) {
        if (!seenRealPitcherByHalf[half]) {
          // Backfill earlier placeholder PAs in this same half before the first pitcher name appeared
          for (const prevPa of plateAppearances) {
            if (prevPa.half === half && isPlaceholderPitcher(prevPa.pitcher)) {
              prevPa.pitcher = explicitPitcher;
            }
          }
          for (const bucket of paPitchBuckets) {
            for (const prevP of bucket.pitches) {
              if (prevP.half === half && isPlaceholderPitcher(prevP.pitcher)) {
                prevP.pitcher = explicitPitcher;
              }
            }
          }
          seenRealPitcherByHalf[half] = true;
        }
        currentPitcherByHalf[half] = explicitPitcher;
      }
      const pitcher = currentPitcherByHalf[half];

      const outsBefore = Number(play.outs_before ?? play.outs ?? 0);
      const outcomeInfo = classifyOutcome(combinedDesc);
      const runsScored = Number(play.runs_scored ?? countRunsInDescription(combinedDesc));
      const rbi = Number(play.rbi ?? (outcomeInfo.category === 'ROE' ? 0 : runsScored));

      if (play.away_score !== undefined) scoreAway = Number(play.away_score);
      else if (half === 'Top') scoreAway += runsScored;
      if (play.home_score !== undefined) scoreHome = Number(play.home_score);
      else if (half === 'Bottom') scoreHome += runsScored;

      paIndex += 1;
      const paId = `${meta.gameId}-PA-${String(paIndex).padStart(3, '0')}`;

      let balls = 0;
      let strikes = 0;
      let pitchInPa = 0;
      const paPitches = [];

      for (const step of rawSteps) {
        const { stepObj, stepText, stepType } = resolveStepTextAndType(step, playerMap);
        if (isOutcomeSentence(stepText)) continue;
        const classified = classifyPitch(stepText, stepType);
        if (!classified) continue;

        pitchInPa += 1;
        realPitchStepsCount += 1;

        const pitchType = (stepObj && (stepObj.pitch_type || stepObj.pitchType)) || classified.pitch_type || '';
        const velocity = (stepObj && (stepObj.velocity_mph || stepObj.velocity || stepObj.speed)) || classified.velocity_mph || '';

        paPitches.push({
          pitch_id: '',
          pa_id: paId,
          game_id: meta.gameId,
          game_date: meta.gameDate,
          inning,
          half,
          pitch_in_game: 0,
          pitch_in_pa: pitchInPa,
          batter,
          pitcher,
          balls_before: balls,
          strikes_before: strikes,
          count_before: `${balls}-${strikes}`,
          outs_before: outsBefore,
          pitch_result: classified.pitch_result,
          is_strike: classified.is_strike,
          is_ball: classified.is_ball,
          is_swing: classified.is_swing,
          is_whiff: classified.is_whiff,
          is_foul: classified.is_foul,
          is_in_play: classified.is_in_play,
          pitch_type: pitchType,
          velocity_mph: velocity,
          description: cleanText(stepText)
        });

        if (classified.is_ball && balls < 4) balls += 1;
        else if (classified.is_foul) {
          if (strikes < 2) strikes += 1;
        } else if (classified.is_strike && !classified.is_in_play && strikes < 3) {
          strikes += 1;
        }
      }

      const outsAfter = Math.min(3, Number(play.outs_after ?? (outsBefore + outcomeInfo.outsAdded)));

      const paObj = {
        pa_id: paId,
        game_id: meta.gameId,
        game_date: meta.gameDate,
        inning,
        half,
        pa_index: paIndex,
        batting_team: battingTeam,
        fielding_team: fieldingTeam,
        batter,
        pitcher,
        outs_before: outsBefore,
        outs_after: outsAfter,
        runners_before: play.runners_before || '---',
        score_away: scoreAway,
        score_home: scoreHome,
        pitches_in_pa: paPitches.length,
        balls,
        strikes,
        first_pitch_result: paPitches[0] ? paPitches[0].pitch_result : '',
        outcome: outcomeInfo.outcome,
        outcome_category: outcomeInfo.category,
        rbi,
        runs_scored: runsScored,
        batted_ball_type: extractBattedBallType(combinedDesc),
        hit_location: extractHitLocation(combinedDesc),
        description: combinedDesc
      };

      plateAppearances.push(paObj);
      paPitchBuckets.push({ pa: paObj, outcomeInfo, pitches: paPitches, balls, strikes });
    }

    // Only if /plays genuinely carried pitch-by-pitch steps for this game, fill in any omitted terminal pitch
    // (e.g., GameChanger at_plate_details lists "Ball 1", "Strike 1 looking" and omits the final "In play" pitch).
    let pitchInGame = 0;
    for (const bucket of paPitchBuckets) {
      const { pa, outcomeInfo, pitches: paPitches } = bucket;
      let { balls, strikes } = bucket;

      if (realPitchStepsCount > 0) {
        const lastPitch = paPitches[paPitches.length - 1];
        const isBattedOutcome = ['1B', '2B', '3B', 'HR', 'OUT', 'ROE', 'FC', 'SF', 'SH'].includes(outcomeInfo.category);

        if (isBattedOutcome && (!lastPitch || !lastPitch.is_in_play)) {
          paPitches.push({
            pitch_id: '',
            pa_id: pa.pa_id,
            game_id: meta.gameId,
            game_date: meta.gameDate,
            inning: pa.inning,
            half: pa.half,
            pitch_in_game: 0,
            pitch_in_pa: paPitches.length + 1,
            batter: pa.batter,
            pitcher: pa.pitcher,
            balls_before: balls,
            strikes_before: strikes,
            count_before: `${balls}-${strikes}`,
            outs_before: pa.outs_before,
            pitch_result: 'In Play',
            is_strike: true,
            is_ball: false,
            is_swing: true,
            is_whiff: false,
            is_foul: false,
            is_in_play: true,
            pitch_type: extractPitchType(pa.description),
            velocity_mph: extractVelocity(pa.description),
            description: `In play (${outcomeInfo.outcome})`
          });
        } else if (outcomeInfo.category === 'HBP' && (!lastPitch || lastPitch.pitch_result !== 'Hit By Pitch')) {
          paPitches.push({
            pitch_id: '',
            pa_id: pa.pa_id,
            game_id: meta.gameId,
            game_date: meta.gameDate,
            inning: pa.inning,
            half: pa.half,
            pitch_in_game: 0,
            pitch_in_pa: paPitches.length + 1,
            batter: pa.batter,
            pitcher: pa.pitcher,
            balls_before: balls,
            strikes_before: strikes,
            count_before: `${balls}-${strikes}`,
            outs_before: pa.outs_before,
            pitch_result: 'Hit By Pitch',
            is_strike: false,
            is_ball: true,
            is_swing: false,
            is_whiff: false,
            is_foul: false,
            is_in_play: false,
            pitch_type: '',
            velocity_mph: '',
            description: 'Hit By Pitch'
          });
        } else if (outcomeInfo.category === 'BB' && balls === 3) {
          paPitches.push({
            pitch_id: '',
            pa_id: pa.pa_id,
            game_id: meta.gameId,
            game_date: meta.gameDate,
            inning: pa.inning,
            half: pa.half,
            pitch_in_game: 0,
            pitch_in_pa: paPitches.length + 1,
            batter: pa.batter,
            pitcher: pa.pitcher,
            balls_before: balls,
            strikes_before: strikes,
            count_before: `${balls}-${strikes}`,
            outs_before: pa.outs_before,
            pitch_result: 'Ball',
            is_strike: false,
            is_ball: true,
            is_swing: false,
            is_whiff: false,
            is_foul: false,
            is_in_play: false,
            pitch_type: '',
            velocity_mph: '',
            description: 'Ball 4'
          });
          balls = 4;
        } else if (outcomeInfo.category === 'K' && strikes === 2) {
          const isLooking = /looking/i.test(outcomeInfo.outcome);
          const isFoulTip = /foul tip/i.test(outcomeInfo.outcome);
          paPitches.push({
            pitch_id: '',
            pa_id: pa.pa_id,
            game_id: meta.gameId,
            game_date: meta.gameDate,
            inning: pa.inning,
            half: pa.half,
            pitch_in_game: 0,
            pitch_in_pa: paPitches.length + 1,
            batter: pa.batter,
            pitcher: pa.pitcher,
            balls_before: balls,
            strikes_before: strikes,
            count_before: `${balls}-${strikes}`,
            outs_before: pa.outs_before,
            pitch_result: isFoulTip ? 'Foul Tip' : (isLooking ? 'Called Strike' : 'Swinging Strike'),
            is_strike: true,
            is_ball: false,
            is_swing: !isLooking,
            is_whiff: !isLooking && !isFoulTip,
            is_foul: isFoulTip,
            is_in_play: false,
            pitch_type: '',
            velocity_mph: '',
            description: isFoulTip ? 'Foul Tip (Strike 3)' : (isLooking ? 'Strike 3 looking' : 'Strike 3 swinging')
          });
          strikes = 3;
        }
      }

      for (let i = 0; i < paPitches.length; i++) {
        pitchInGame += 1;
        const p = paPitches[i];
        p.pitch_in_game = pitchInGame;
        p.pitch_in_pa = i + 1;
        p.pitch_id = `${meta.gameId}-P-${String(pitchInGame).padStart(4, '0')}`;
        pitches.push(p);
      }

      pa.pitches_in_pa = paPitches.length;
      pa.balls = balls;
      pa.strikes = strikes;
      pa.first_pitch_result = paPitches[0] ? paPitches[0].pitch_result : '';
    }

    const maxInning = plateAppearances.reduce((m, p) => Math.max(m, p.inning), 1);

    return {
      schemaVersion: SCHEMA_VERSION,
      game: {
        game_id: meta.gameId,
        game_date: meta.gameDate,
        away_team: meta.awayTeam,
        home_team: meta.homeTeam,
        away_score: scoreAway,
        home_score: scoreHome,
        innings: maxInning,
        total_pa: plateAppearances.length,
        total_pitches: pitches.length,
        source: 'gc-api-plays',
        synced_at: new Date().toISOString(),
        source_url: meta.sourceUrl
      },
      plateAppearances,
      pitches,
      playerMap
    };
  }

  function unwrapEventData(ev) {
    let raw = ev && ev.event_data !== undefined ? ev.event_data : ev;
    if (typeof raw === 'string') {
      try {
        raw = JSON.parse(raw);
      } catch (_) {
        return { description: raw };
      }
    }
    if (!raw || typeof raw !== 'object') return {};
    const attrs = raw.attributes && typeof raw.attributes === 'object' ? raw.attributes : {};
    const nested = raw.data && typeof raw.data === 'object' ? raw.data : {};
    const payload = raw.payload && typeof raw.payload === 'object' ? raw.payload : {};
    return { ...raw, ...payload, ...nested, ...attrs };
  }

  function normalizeEventsJSON(data, playerMap, meta) {
    const rawEvents = Array.isArray(data) ? data : (data.events || []);
    const plateAppearances = [];
    const pitches = [];

    let inning = 1;
    let half = 'Top';
    let outs = 0;
    let scoreAway = 0;
    let scoreHome = 0;
    let balls = 0;
    let strikes = 0;
    let paIndex = 0;
    let pitchInGame = 0;
    let currentBatter = 'Unknown Batter';
    let currentPitcherByHalf = { Top: 'Home Pitcher', Bottom: 'Away Pitcher' };
    const seenRealPitcherByHalf = { Top: false, Bottom: false };
    let currentPaPitches = [];
    let currentOutsBefore = 0;

    function setPitcherForHalf(targetHalf, name) {
      if (!name || isPlaceholderPitcher(name)) return;
      if (!seenRealPitcherByHalf[targetHalf]) {
        for (const prevPa of plateAppearances) {
          if (prevPa.half === targetHalf && isPlaceholderPitcher(prevPa.pitcher)) prevPa.pitcher = name;
        }
        for (const prevP of pitches) {
          if (prevP.half === targetHalf && isPlaceholderPitcher(prevP.pitcher)) prevP.pitcher = name;
        }
        for (const curP of currentPaPitches) {
          if (curP.half === targetHalf && isPlaceholderPitcher(curP.pitcher)) curP.pitcher = name;
        }
        seenRealPitcherByHalf[targetHalf] = true;
      }
      currentPitcherByHalf[targetHalf] = name;
    }

    function flushPA(descText, explicitOutcome) {
      if (currentPaPitches.length === 0 && !descText) return;
      paIndex += 1;
      const paId = `${meta.gameId}-PA-${String(paIndex).padStart(3, '0')}`;
      const desc = cleanText(descText || explicitOutcome || 'Plate Appearance');
      const outcomeInfo = classifyOutcome(desc);
      const runs = countRunsInDescription(desc);
      if (half === 'Top') scoreAway += runs;
      else scoreHome += runs;

      const paBatter = currentPaPitches[0] && currentPaPitches[0].batter !== 'Unknown Batter'
        ? currentPaPitches[0].batter
        : currentBatter;
      const paPitcher = currentPitcherByHalf[half];

      for (const p of currentPaPitches) {
        p.pa_id = paId;
        if (isPlaceholderPitcher(p.pitcher) && !isPlaceholderPitcher(paPitcher)) p.pitcher = paPitcher;
        pitches.push(p);
      }

      const outsAfter = Math.min(3, currentOutsBefore + outcomeInfo.outsAdded);
      outs = outsAfter;

      plateAppearances.push({
        pa_id: paId,
        game_id: meta.gameId,
        game_date: meta.gameDate,
        inning,
        half,
        pa_index: paIndex,
        batting_team: half === 'Top' ? meta.awayTeam : meta.homeTeam,
        fielding_team: half === 'Top' ? meta.homeTeam : meta.awayTeam,
        batter: paBatter,
        pitcher: paPitcher,
        outs_before: currentOutsBefore,
        outs_after: outsAfter,
        runners_before: '---',
        score_away: scoreAway,
        score_home: scoreHome,
        pitches_in_pa: currentPaPitches.length,
        balls,
        strikes,
        first_pitch_result: currentPaPitches[0] ? currentPaPitches[0].pitch_result : '',
        outcome: outcomeInfo.outcome,
        outcome_category: outcomeInfo.category,
        rbi: outcomeInfo.category === 'ROE' ? 0 : runs,
        runs_scored: runs,
        batted_ball_type: extractBattedBallType(desc),
        hit_location: extractHitLocation(desc),
        description: desc
      });

      currentPaPitches = [];
      balls = 0;
      strikes = 0;
      currentOutsBefore = outs;
    }

    for (const ev of rawEvents) {
      if (!ev || typeof ev !== 'object') continue;
      const ed = unwrapEventData(ev);
      const code = String(ev.code || ed.code || ed.event_type || ed.type || '').toLowerCase();

      if (code.includes('new_inning') || code.includes('half_inning') || code === 'end_half_inning') {
        if (currentPaPitches.length > 0) {
          flushPA(`${currentBatter} plate appearance`);
        }
        if (ed.inning) inning = Number(ed.inning);
        if (ed.half) half = /bot/i.test(ed.half) ? 'Bottom' : 'Top';
        else if (code.includes('end_half')) {
          if (half === 'Top') half = 'Bottom';
          else {
            half = 'Top';
            inning += 1;
          }
        }
        outs = 0;
        currentOutsBefore = 0;
        balls = 0;
        strikes = 0;
        continue;
      }

      // Defensive substitution / pitching change
      if (code.includes('pitching_change') || ((code.includes('sub') || code.includes('lineup')) && /^(p|pitcher)$/i.test(String(ed.position || ed.defensive_position || '')))) {
        const subPitcherId = ed.pitcher_id || ed.incoming_player_id || ed.player_id || ed.playerId;
        const subPitcherName = (subPitcherId && playerMap[subPitcherId]) || ed.pitcher || ed.player_name || '';
        if (subPitcherName) setPitcherForHalf(half, subPitcherName);
        continue;
      }

      // Resolve pitcher before pitch/outcome
      const eventPitcher =
        (ed.pitcher_id && playerMap[ed.pitcher_id]) ||
        (ed.pitcherId && playerMap[ed.pitcherId]) ||
        ed.pitcher ||
        extractPitcherFromText(ed.description || ed.text || ed.message || '');
      if (eventPitcher) setPitcherForHalf(half, eventPitcher);

      // Resolve batter — if batter changes mid-stream while pitches are buffered, flush prior PA cleanly
      const eventBatter =
        (ed.batter_id && playerMap[ed.batter_id]) ||
        (ed.batterId && playerMap[ed.batterId]) ||
        ed.batter ||
        ((code.includes('new_batter') || code.includes('at_bat_start') || code.includes('batter_up')) && ed.player_id && playerMap[ed.player_id]) ||
        '';

      if (eventBatter) {
        if (
          currentPaPitches.length > 0 &&
          currentBatter !== 'Unknown Batter' &&
          eventBatter !== currentBatter
        ) {
          flushPA(`${currentBatter} plate appearance`);
        }
        currentBatter = eventBatter;
      }

      if (code.includes('new_batter') || code.includes('at_bat_start') || code.includes('batter_up')) {
        continue;
      }

      const text = resolveTemplate(ed.description || ed.text || ed.message || ed.pitch_result || ed.result || ed.call || code, playerMap);
      const explicitType = ed.pitch_result || ed.pitch_call || ed.call || ed.result || code;
      const pitchInfo = classifyPitch(text, explicitType);

      const isPitchEvent =
        Boolean(pitchInfo) &&
        (
          code.includes('pitch') ||
          code.includes('ball') ||
          code.includes('strike') ||
          code.includes('foul') ||
          code.includes('swing') ||
          code.includes('in_play') ||
          code.includes('hbp') ||
          Boolean(ed.pitch_result || ed.pitch_call || ed.pitch_type || ed.velocity_mph || ed.velocity)
        );

      if (isPitchEvent) {
        pitchInGame += 1;
        const pObj = {
          pitch_id: `${meta.gameId}-P-${String(pitchInGame).padStart(4, '0')}`,
          pa_id: '',
          game_id: meta.gameId,
          game_date: meta.gameDate,
          inning,
          half,
          pitch_in_game: pitchInGame,
          pitch_in_pa: currentPaPitches.length + 1,
          batter: currentBatter,
          pitcher: currentPitcherByHalf[half],
          balls_before: balls,
          strikes_before: strikes,
          count_before: `${balls}-${strikes}`,
          outs_before: currentOutsBefore,
          pitch_result: pitchInfo.pitch_result,
          is_strike: pitchInfo.is_strike,
          is_ball: pitchInfo.is_ball,
          is_swing: pitchInfo.is_swing,
          is_whiff: pitchInfo.is_whiff,
          is_foul: pitchInfo.is_foul,
          is_in_play: pitchInfo.is_in_play,
          pitch_type: ed.pitch_type || ed.pitchType || pitchInfo.pitch_type || '',
          velocity_mph: ed.velocity_mph || ed.velocity || ed.speed || pitchInfo.velocity_mph || '',
          description: cleanText(text)
        };
        currentPaPitches.push(pObj);

        if (pitchInfo.is_ball) balls += 1;
        else if (pitchInfo.is_foul) {
          if (strikes < 2) strikes += 1;
        } else if (pitchInfo.is_strike && !pitchInfo.is_in_play) {
          strikes += 1;
        }

        const rawInPlayOutcome = ed.outcome_text || ed.outcome || ed.play_result || ed.play_type || ed.hit_type || '';
        if (pitchInfo.pitch_result === 'Hit By Pitch') {
          flushPA(`${currentBatter} is hit by pitch`);
        } else if (balls >= 4) {
          flushPA(`${currentBatter} walks`);
        } else if (strikes >= 3 && !pitchInfo.is_foul) {
          const how = pitchInfo.is_whiff ? 'swinging' : 'looking';
          flushPA(`${currentBatter} strikes out ${how}`);
        } else if (pitchInfo.is_in_play && rawInPlayOutcome) {
          const formatted = resolveTemplate(String(rawInPlayOutcome).replace(/_/g, ' '), playerMap);
          flushPA(isOutcomeSentence(formatted) ? formatted : `${currentBatter} ${formatted}`);
        }
        continue;
      }

      if (code.includes('at_bat_end') || code.includes('play_result') || code.includes('plate_appearance') || code.includes('ball_in_play')) {
        flushPA(text, ed.outcome || ed.play_result);
      }
    }

    if (currentPaPitches.length > 0) {
      flushPA(`${currentBatter} incomplete plate appearance`);
    }

    return {
      schemaVersion: SCHEMA_VERSION,
      game: {
        game_id: meta.gameId,
        game_date: meta.gameDate,
        away_team: meta.awayTeam,
        home_team: meta.homeTeam,
        away_score: scoreAway,
        home_score: scoreHome,
        innings: plateAppearances.reduce((m, p) => Math.max(m, p.inning), 1),
        total_pa: plateAppearances.length,
        total_pitches: pitches.length,
        source: 'gc-api-events',
        synced_at: new Date().toISOString(),
        source_url: meta.sourceUrl
      },
      plateAppearances,
      pitches,
      playerMap
    };
  }

  /**
   * Parse GameChanger play-by-play text (scraped from web.gc.com Plays tab or pasted manually).
   * Supports BOTH chronological order (pitches before outcome) AND expanded web.gc.com card order
   * (outcome sentence above its expanded pitch list).
   */
  function parsePlayByPlayText(rawText, meta) {
    const opts = meta || {};
    const awayTeam = cleanText(opts.away_team) || 'Away Team';
    const homeTeam = cleanText(opts.home_team) || 'Home Team';
    const gameDate = opts.game_date || new Date().toISOString().slice(0, 10);
    const sourceUrl = opts.source_url || '';
    const gameId =
      opts.game_id ||
      `gc-${slugify(awayTeam)}-${slugify(homeTeam)}-${gameDate}-${hashString(String(rawText || '').slice(0, 500))}`;

    const lines = String(rawText || '')
      .split(/\r?\n/)
      .map((l) => cleanText(l))
      .filter(Boolean);

    // Detect layout order: on web.gc.com Plays cards, the outcome sentence appears ABOVE the expanded pitch list
    let firstPitchIdx = -1;
    let firstOutcomeIdx = -1;
    let explicitPitchCount = 0;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (isOutcomeSentence(l)) {
        if (firstOutcomeIdx < 0) firstOutcomeIdx = i;
      } else if (classifyPitch(l)) {
        explicitPitchCount += 1;
        if (firstPitchIdx < 0) firstPitchIdx = i;
      }
    }
    const cardOrder = firstOutcomeIdx >= 0 && firstPitchIdx > firstOutcomeIdx;

    const plateAppearances = [];
    const pitches = [];
    const paBuckets = [];

    let inning = 1;
    let half = 'Top';
    let outs = 0;
    let scoreAway = 0;
    let scoreHome = 0;
    let currentPitcherByHalf = { Top: `${homeTeam} Pitcher`, Bottom: `${awayTeam} Pitcher` };
    const seenRealPitcherByHalf = { Top: false, Bottom: false };

    let currentBatter = '';
    let pendingPitches = [];
    let activeCardBucket = null;
    let balls = 0;
    let strikes = 0;
    let paIndex = 0;
    let runners = [false, false, false]; // 1B, 2B, 3B

    function setPitcherForHalf(targetHalf, name) {
      if (!name || isPlaceholderPitcher(name)) return;
      if (!seenRealPitcherByHalf[targetHalf]) {
        for (const prevPa of plateAppearances) {
          if (prevPa.half === targetHalf && isPlaceholderPitcher(prevPa.pitcher)) prevPa.pitcher = name;
        }
        for (const bucket of paBuckets) {
          for (const prevP of bucket.pitches) {
            if (prevP.half === targetHalf && isPlaceholderPitcher(prevP.pitcher)) prevP.pitcher = name;
          }
        }
        seenRealPitcherByHalf[targetHalf] = true;
      }
      currentPitcherByHalf[targetHalf] = name;
    }

    function runnersCode() {
      return `${runners[0] ? '1' : '-'}${runners[1] ? '2' : '-'}${runners[2] ? '3' : '-'}`;
    }

    function advanceRunners(outcomeCat, runsScored) {
      if (outcomeCat === 'HR') {
        runners = [false, false, false];
        return;
      }
      if (outcomeCat === '3B') {
        runners = [false, false, true];
        return;
      }
      if (outcomeCat === '2B') {
        runners = [false, true, runners[0] && runsScored === 0];
        return;
      }
      if (outcomeCat === '1B' || outcomeCat === 'ROE' || outcomeCat === 'FC') {
        runners = [true, runners[0], runners[1] && runsScored === 0];
        return;
      }
      if (outcomeCat === 'BB' || outcomeCat === 'HBP') {
        if (runners[0] && runners[1]) runners = [true, true, true];
        else if (runners[0]) runners = [true, true, runners[2]];
        else runners = [true, runners[1], runners[2]];
      }
    }

    function resetHalf(newInning, newHalf) {
      inning = newInning;
      half = newHalf;
      outs = 0;
      balls = 0;
      strikes = 0;
      pendingPitches = [];
      activeCardBucket = null;
      currentBatter = '';
      runners = [false, false, false];
    }

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];

      // 1. Inning headers: "Top 1st", "Bottom 3rd", "Top of the 4th", "Bot 2nd - Eagles"
      const inningMatch = line.match(/^(top|bottom|bot)(?:\s+of\s+(?:the\s+)?)?\s*(\d+)(?:st|nd|rd|th)?\b/i);
      if (inningMatch) {
        const parsedHalf = /^bot/i.test(inningMatch[1]) ? 'Bottom' : 'Top';
        const parsedInning = parseInt(inningMatch[2], 10);
        resetHalf(parsedInning, parsedHalf);
        continue;
      }

      // 2. Pitcher declarations / changes
      const pitcherMatch =
        line.match(/^(?:pitching change|pitcher|now pitching)[:\s-]+([A-Z][a-zA-Z'’.-]+(?:\s+[A-Z][a-zA-Z'’.-]+){0,2})/i) ||
        line.match(/^([A-Z][a-zA-Z'’.-]+(?:\s+[A-Z][a-zA-Z'’.-]+){0,2})\s+(?:in at pitcher|takes the mound|relieves|now pitching)\b/i);
      if (pitcherMatch && !isOutcomeSentence(line)) {
        setPitcherForHalf(half, cleanText(pitcherMatch[1]));
        continue;
      }

      // 3. Explicit "At bat: Batter vs Pitcher" header line
      const vsMatch = line.match(/^(?:at bat[:\s]+)?([A-Z][a-zA-Z'’.-]+(?:\s+[A-Z][a-zA-Z'’.-]+){0,2})\s+vs\.?\s+([A-Z][a-zA-Z'’.-]+(?:\s+[A-Z][a-zA-Z'’.-]+){0,2})$/i);
      if (vsMatch) {
        currentBatter = cleanText(vsMatch[1]);
        setPitcherForHalf(half, cleanText(vsMatch[2]));
        continue;
      }

      // 4. Scoreboard line e.g. "Score: Away 2 - Home 1" or "Eagles 2, Tigers 1"
      if (/^(?:score|end of|summary|totals?)\b/i.test(line) && line.length < 48) {
        continue;
      }

      // 5. Individual pitch line
      const lineIsOutcome = isOutcomeSentence(line);

      if (!lineIsOutcome) {
        const pitchInfo = classifyPitch(line);
        if (pitchInfo) {
          if (cardOrder && activeCardBucket) {
            const b = activeCardBucket;
            b.pitches.push({
              pitch_id: '',
              pa_id: b.pa.pa_id,
              game_id: gameId,
              game_date: gameDate,
              inning: b.pa.inning,
              half: b.pa.half,
              pitch_in_game: 0,
              pitch_in_pa: b.pitches.length + 1,
              batter: b.pa.batter,
              pitcher: b.pa.pitcher,
              balls_before: b.balls,
              strikes_before: b.strikes,
              count_before: `${b.balls}-${b.strikes}`,
              outs_before: b.pa.outs_before,
              pitch_result: pitchInfo.pitch_result,
              is_strike: pitchInfo.is_strike,
              is_ball: pitchInfo.is_ball,
              is_swing: pitchInfo.is_swing,
              is_whiff: pitchInfo.is_whiff,
              is_foul: pitchInfo.is_foul,
              is_in_play: pitchInfo.is_in_play,
              pitch_type: pitchInfo.pitch_type,
              velocity_mph: pitchInfo.velocity_mph,
              description: line
            });
            if (pitchInfo.is_ball && b.balls < 4) b.balls += 1;
            else if (pitchInfo.is_foul) {
              if (b.strikes < 2) b.strikes += 1;
            } else if (pitchInfo.is_strike && !pitchInfo.is_in_play && b.strikes < 3) {
              b.strikes += 1;
            }
          } else {
            pendingPitches.push({
              balls_before: balls,
              strikes_before: strikes,
              count_before: `${balls}-${strikes}`,
              outs_before: outs,
              pitch_result: pitchInfo.pitch_result,
              is_strike: pitchInfo.is_strike,
              is_ball: pitchInfo.is_ball,
              is_swing: pitchInfo.is_swing,
              is_whiff: pitchInfo.is_whiff,
              is_foul: pitchInfo.is_foul,
              is_in_play: pitchInfo.is_in_play,
              pitch_type: pitchInfo.pitch_type,
              velocity_mph: pitchInfo.velocity_mph,
              description: line
            });

            if (pitchInfo.is_ball && balls < 4) balls += 1;
            else if (pitchInfo.is_foul) {
              if (strikes < 2) strikes += 1;
            } else if (pitchInfo.is_strike && !pitchInfo.is_in_play && strikes < 3) {
              strikes += 1;
            }
          }
          continue;
        }
      }

      // 6. Plate appearance outcome line
      if (lineIsOutcome) {
        const detectedPitcher = extractPitcherFromText(line);
        if (detectedPitcher) setPitcherForHalf(half, detectedPitcher);

        const batter = extractBatterName(line) || currentBatter || 'Unknown Batter';
        const pitcher = currentPitcherByHalf[half];
        const outcomeInfo = classifyOutcome(line);
        const runsScored = countRunsInDescription(line);
        const rbi = outcomeInfo.category === 'ROE' ? 0 : runsScored;
        const runnersBefore = runnersCode();

        if (half === 'Top') scoreAway += runsScored;
        else scoreHome += runsScored;

        paIndex += 1;
        const paId = `${gameId}-PA-${String(paIndex).padStart(3, '0')}`;

        const outsBefore = outs;
        outs = Math.min(3, outs + outcomeInfo.outsAdded);

        const paObj = {
          pa_id: paId,
          game_id: gameId,
          game_date: gameDate,
          inning,
          half,
          pa_index: paIndex,
          batting_team: half === 'Top' ? awayTeam : homeTeam,
          fielding_team: half === 'Top' ? homeTeam : awayTeam,
          batter,
          pitcher,
          outs_before: outsBefore,
          outs_after: outs,
          runners_before: runnersBefore,
          score_away: scoreAway,
          score_home: scoreHome,
          pitches_in_pa: 0,
          balls: cardOrder ? 0 : balls,
          strikes: cardOrder ? 0 : strikes,
          first_pitch_result: '',
          outcome: outcomeInfo.outcome,
          outcome_category: outcomeInfo.category,
          rbi,
          runs_scored: runsScored,
          batted_ball_type: extractBattedBallType(line),
          hit_location: extractHitLocation(line),
          description: line
        };

        const paPitches = cardOrder
          ? []
          : pendingPitches.map((p, idx) => ({
              pitch_id: '',
              pa_id: paId,
              game_id: gameId,
              game_date: gameDate,
              inning,
              half,
              pitch_in_game: 0,
              pitch_in_pa: idx + 1,
              batter,
              pitcher,
              balls_before: p.balls_before,
              strikes_before: p.strikes_before,
              count_before: p.count_before,
              outs_before: p.outs_before,
              pitch_result: p.pitch_result,
              is_strike: p.is_strike,
              is_ball: p.is_ball,
              is_swing: p.is_swing,
              is_whiff: p.is_whiff,
              is_foul: p.is_foul,
              is_in_play: p.is_in_play,
              pitch_type: p.pitch_type,
              velocity_mph: p.velocity_mph,
              description: p.description
            }));

        const bucket = {
          pa: paObj,
          outcomeInfo,
          pitches: paPitches,
          balls: cardOrder ? 0 : balls,
          strikes: cardOrder ? 0 : strikes
        };

        plateAppearances.push(paObj);
        paBuckets.push(bucket);
        activeCardBucket = cardOrder ? bucket : null;

        advanceRunners(outcomeInfo.category, runsScored);
        pendingPitches = [];
        balls = 0;
        strikes = 0;
        currentBatter = '';
        continue;
      }

      // 7. Standalone batter header line (e.g. "Marcus Vance" or "#7 Marcus Vance")
      if (/^(?:#\d+\s+)?[A-Z][a-zA-Z'’.-]+\s+[A-Z][a-zA-Z'’.-]+$/.test(line) && line.length <= 32) {
        currentBatter = line.replace(/^#\d+\s+/, '');
      }
    }

    // Finalize pitch numbering and (only when real pitch lines exist in the text) fill in omitted terminal pitches
    let pitchInGame = 0;
    for (const bucket of paBuckets) {
      const { pa, outcomeInfo, pitches: paPitches } = bucket;
      let { balls: bCount, strikes: sCount } = bucket;

      if (explicitPitchCount > 0) {
        const lastPitch = paPitches[paPitches.length - 1];
        const isBattedOutcome = ['1B', '2B', '3B', 'HR', 'OUT', 'ROE', 'FC', 'SF', 'SH'].includes(outcomeInfo.category);

        if (isBattedOutcome && (!lastPitch || !lastPitch.is_in_play)) {
          paPitches.push({
            pitch_id: '',
            pa_id: pa.pa_id,
            game_id: gameId,
            game_date: gameDate,
            inning: pa.inning,
            half: pa.half,
            pitch_in_game: 0,
            pitch_in_pa: paPitches.length + 1,
            batter: pa.batter,
            pitcher: pa.pitcher,
            balls_before: bCount,
            strikes_before: sCount,
            count_before: `${bCount}-${sCount}`,
            outs_before: pa.outs_before,
            pitch_result: 'In Play',
            is_strike: true,
            is_ball: false,
            is_swing: true,
            is_whiff: false,
            is_foul: false,
            is_in_play: true,
            pitch_type: extractPitchType(pa.description),
            velocity_mph: extractVelocity(pa.description),
            description: `In play (${outcomeInfo.outcome})`
          });
        } else if (outcomeInfo.category === 'HBP' && (!lastPitch || lastPitch.pitch_result !== 'Hit By Pitch')) {
          paPitches.push({
            pitch_id: '',
            pa_id: pa.pa_id,
            game_id: gameId,
            game_date: gameDate,
            inning: pa.inning,
            half: pa.half,
            pitch_in_game: 0,
            pitch_in_pa: paPitches.length + 1,
            batter: pa.batter,
            pitcher: pa.pitcher,
            balls_before: bCount,
            strikes_before: sCount,
            count_before: `${bCount}-${sCount}`,
            outs_before: pa.outs_before,
            pitch_result: 'Hit By Pitch',
            is_strike: false,
            is_ball: true,
            is_swing: false,
            is_whiff: false,
            is_foul: false,
            is_in_play: false,
            pitch_type: '',
            velocity_mph: '',
            description: 'Hit By Pitch'
          });
        } else if (outcomeInfo.category === 'BB' && bCount === 3) {
          paPitches.push({
            pitch_id: '',
            pa_id: pa.pa_id,
            game_id: gameId,
            game_date: gameDate,
            inning: pa.inning,
            half: pa.half,
            pitch_in_game: 0,
            pitch_in_pa: paPitches.length + 1,
            batter: pa.batter,
            pitcher: pa.pitcher,
            balls_before: bCount,
            strikes_before: sCount,
            count_before: `${bCount}-${sCount}`,
            outs_before: pa.outs_before,
            pitch_result: 'Ball',
            is_strike: false,
            is_ball: true,
            is_swing: false,
            is_whiff: false,
            is_foul: false,
            is_in_play: false,
            pitch_type: '',
            velocity_mph: '',
            description: 'Ball 4'
          });
          bCount = 4;
        } else if (outcomeInfo.category === 'K' && sCount === 2) {
          const isLooking = /looking/i.test(outcomeInfo.outcome);
          const isFoulTip = /foul tip/i.test(outcomeInfo.outcome);
          paPitches.push({
            pitch_id: '',
            pa_id: pa.pa_id,
            game_id: gameId,
            game_date: gameDate,
            inning: pa.inning,
            half: pa.half,
            pitch_in_game: 0,
            pitch_in_pa: paPitches.length + 1,
            batter: pa.batter,
            pitcher: pa.pitcher,
            balls_before: bCount,
            strikes_before: sCount,
            count_before: `${bCount}-${sCount}`,
            outs_before: pa.outs_before,
            pitch_result: isFoulTip ? 'Foul Tip' : (isLooking ? 'Called Strike' : 'Swinging Strike'),
            is_strike: true,
            is_ball: false,
            is_swing: !isLooking,
            is_whiff: !isLooking && !isFoulTip,
            is_foul: isFoulTip,
            is_in_play: false,
            pitch_type: '',
            velocity_mph: '',
            description: isFoulTip ? 'Foul Tip (Strike 3)' : (isLooking ? 'Strike 3 looking' : 'Strike 3 swinging')
          });
          sCount = 3;
        }
      }

      for (let i = 0; i < paPitches.length; i++) {
        pitchInGame += 1;
        const p = paPitches[i];
        p.pitch_in_game = pitchInGame;
        p.pitch_in_pa = i + 1;
        p.pitch_id = `${gameId}-P-${String(pitchInGame).padStart(4, '0')}`;
        pitches.push(p);
      }

      pa.pitches_in_pa = paPitches.length;
      pa.balls = bCount;
      pa.strikes = sCount;
      pa.first_pitch_result = paPitches[0] ? paPitches[0].pitch_result : '';
    }

    const maxInning = plateAppearances.reduce((m, p) => Math.max(m, p.inning), 1);

    return stampTeamAndSeason(
      {
        schemaVersion: SCHEMA_VERSION,
        game: {
          game_id: gameId,
          team_name: cleanText(opts.team_name || ''),
          season_year: formatSeasonYear(opts.season_name || opts.season_year || '', opts.season_year || '', gameDate),
          game_date: gameDate,
          away_team: awayTeam,
          home_team: homeTeam,
          away_score: scoreAway,
          home_score: scoreHome,
          innings: maxInning,
          total_pa: plateAppearances.length,
          total_pitches: pitches.length,
          source: opts.source || 'gc-dom-text',
          synced_at: new Date().toISOString(),
          source_url: sourceUrl
        },
        plateAppearances,
        pitches,
        playerMap: {}
      },
      opts.team_name || '',
      opts.season_year || opts.season_name || ''
    );
  }

  /**
   * Compute full team, pitcher, batter, count-matrix, inning, and spray analytics.
   */
  function computeAnalytics(games, plateAppearances, pitches) {
    const gList = games || [];
    const paList = plateAppearances || [];
    const pList = pitches || [];

    const totalPitches = pList.length;
    const totalStrikes = pList.filter((p) => p.is_strike).length;
    const totalBalls = pList.filter((p) => p.is_ball).length;
    const totalSwings = pList.filter((p) => p.is_swing).length;
    const totalWhiffs = pList.filter((p) => p.is_whiff).length;
    const totalFouls = pList.filter((p) => p.is_foul).length;
    const totalInPlay = pList.filter((p) => p.is_in_play).length;
    const totalCalledStrikes = pList.filter((p) => p.pitch_result === 'Called Strike').length;

    const firstPitches = pList.filter((p) => Number(p.pitch_in_pa) === 1);
    const firstPitchStrikes = firstPitches.filter((p) => p.is_strike).length;

    const velocities = pList.map((p) => parseFloat(p.velocity_mph)).filter((v) => !isNaN(v) && v > 0);
    const avgVelo = velocities.length ? velocities.reduce((a, b) => a + b, 0) / velocities.length : null;
    const maxVelo = velocities.length ? Math.max(...velocities) : null;

    // Pitcher breakdown
    const pitcherMap = {};
    for (const p of pList) {
      const name = p.pitcher || 'Unknown Pitcher';
      if (!pitcherMap[name]) {
        pitcherMap[name] = {
          pitcher: name,
          games: new Set(),
          pitches: 0,
          strikes: 0,
          balls: 0,
          calledStrikes: 0,
          swings: 0,
          whiffs: 0,
          fouls: 0,
          inPlay: 0,
          fpTotal: 0,
          fpStrikes: 0,
          bf: 0,
          k: 0,
          bb: 0,
          hbp: 0,
          h: 0,
          hr: 0,
          velos: [],
          pitchMix: {}
        };
      }
      const m = pitcherMap[name];
      m.games.add(p.game_id);
      m.pitches += 1;
      if (p.is_strike) m.strikes += 1;
      if (p.is_ball) m.balls += 1;
      if (p.pitch_result === 'Called Strike') m.calledStrikes += 1;
      if (p.is_swing) m.swings += 1;
      if (p.is_whiff) m.whiffs += 1;
      if (p.is_foul) m.fouls += 1;
      if (p.is_in_play) m.inPlay += 1;
      if (Number(p.pitch_in_pa) === 1) {
        m.fpTotal += 1;
        if (p.is_strike) m.fpStrikes += 1;
      }
      const v = parseFloat(p.velocity_mph);
      if (!isNaN(v) && v > 0) m.velos.push(v);
      if (p.pitch_type) {
        m.pitchMix[p.pitch_type] = (m.pitchMix[p.pitch_type] || 0) + 1;
      }
    }

    for (const pa of paList) {
      const name = pa.pitcher || 'Unknown Pitcher';
      if (!pitcherMap[name]) {
        pitcherMap[name] = {
          pitcher: name, games: new Set(), pitches: 0, strikes: 0, balls: 0, calledStrikes: 0,
          swings: 0, whiffs: 0, fouls: 0, inPlay: 0, fpTotal: 0, fpStrikes: 0,
          bf: 0, k: 0, bb: 0, hbp: 0, h: 0, hr: 0, velos: [], pitchMix: {}
        };
      }
      const m = pitcherMap[name];
      m.games.add(pa.game_id);
      m.bf += 1;
      if (pa.outcome_category === 'K') m.k += 1;
      if (pa.outcome_category === 'BB') m.bb += 1;
      if (pa.outcome_category === 'HBP') m.hbp += 1;
      if (['1B', '2B', '3B', 'HR'].includes(pa.outcome_category)) m.h += 1;
      if (pa.outcome_category === 'HR') m.hr += 1;
    }

    const pitchers = Object.values(pitcherMap)
      .map((m) => ({
        pitcher: m.pitcher,
        games: m.games.size,
        bf: m.bf,
        pitches: m.pitches,
        strikes: m.strikes,
        balls: m.balls,
        strikePct: m.pitches ? (m.strikes / m.pitches) * 100 : 0,
        fpStrikePct: m.fpTotal ? (m.fpStrikes / m.fpTotal) * 100 : 0,
        whiffPct: m.swings ? (m.whiffs / m.swings) * 100 : 0,
        cswPct: m.pitches ? ((m.calledStrikes + m.whiffs) / m.pitches) * 100 : 0,
        k: m.k,
        bb: m.bb,
        h: m.h,
        hr: m.hr,
        pitchesPerPA: m.bf ? m.pitches / m.bf : 0,
        avgVelo: m.velos.length ? m.velos.reduce((a, b) => a + b, 0) / m.velos.length : null,
        maxVelo: m.velos.length ? Math.max(...m.velos) : null,
        pitchMix: m.pitchMix
      }))
      .sort((a, b) => b.pitches - a.pitches);

    // Batter breakdown
    const batterMap = {};
    let teamAB = 0, teamH = 0, teamTB = 0, teamBB = 0, teamHBP = 0, teamSF = 0, teamK = 0, teamQAB = 0;

    for (const pa of paList) {
      const name = pa.batter || 'Unknown Batter';
      if (!batterMap[name]) {
        batterMap[name] = {
          batter: name,
          team: pa.batting_team || '',
          games: new Set(),
          pa: 0, ab: 0, h: 0, b1: 0, b2: 0, b3: 0, hr: 0,
          bb: 0, hbp: 0, sf: 0, sh: 0, k: 0, rbi: 0,
          pitchesSeen: 0, qab: 0
        };
      }
      const b = batterMap[name];
      b.games.add(pa.game_id);
      b.pa += 1;
      b.pitchesSeen += Number(pa.pitches_in_pa || 0);
      b.rbi += Number(pa.rbi || 0);

      const cat = pa.outcome_category;
      const isHit = ['1B', '2B', '3B', 'HR'].includes(cat);
      const isNonAB = ['BB', 'HBP', 'SF', 'SH', 'CI'].includes(cat);

      if (!isNonAB) {
        b.ab += 1;
        teamAB += 1;
      }
      if (isHit) {
        b.h += 1;
        teamH += 1;
      }
      if (cat === '1B') { b.b1 += 1; teamTB += 1; }
      if (cat === '2B') { b.b2 += 1; teamTB += 2; }
      if (cat === '3B') { b.b3 += 1; teamTB += 3; }
      if (cat === 'HR') { b.hr += 1; teamTB += 4; }
      if (cat === 'BB') { b.bb += 1; teamBB += 1; }
      if (cat === 'HBP') { b.hbp += 1; teamHBP += 1; }
      if (cat === 'SF') { b.sf += 1; teamSF += 1; }
      if (cat === 'SH') { b.sh += 1; }
      if (cat === 'K') { b.k += 1; teamK += 1; }

      // Quality At-Bat (QAB): 6+ pitches, 3+ pitches after 2 strikes, hard hit/XBH, walk, sac, or RBI
      const isQAB =
        Number(pa.pitches_in_pa || 0) >= 6 ||
        ['2B', '3B', 'HR', 'BB', 'SF', 'SH'].includes(cat) ||
        pa.batted_ball_type === 'LD' ||
        Number(pa.rbi || 0) > 0;
      if (isQAB) {
        b.qab += 1;
        teamQAB += 1;
      }
    }

    const batters = Object.values(batterMap)
      .map((b) => {
        const tb = b.b1 + 2 * b.b2 + 3 * b.b3 + 4 * b.hr;
        const avg = b.ab ? b.h / b.ab : 0;
        const obpDen = b.ab + b.bb + b.hbp + b.sf;
        const obp = obpDen ? (b.h + b.bb + b.hbp) / obpDen : 0;
        const slg = b.ab ? tb / b.ab : 0;
        return {
          batter: b.batter,
          team: b.team,
          games: b.games.size,
          pa: b.pa,
          ab: b.ab,
          h: b.h,
          b1: b.b1,
          b2: b.b2,
          b3: b.b3,
          hr: b.hr,
          bb: b.bb,
          hbp: b.hbp,
          k: b.k,
          rbi: b.rbi,
          avg,
          obp,
          slg,
          ops: obp + slg,
          pitchesPerPA: b.pa ? b.pitchesSeen / b.pa : 0,
          qabPct: b.pa ? (b.qab / b.pa) * 100 : 0
        };
      })
      .sort((a, b) => b.ops - a.ops || b.pa - a.pa);

    // Count leverage matrix (0-0 through 3-2)
    const countMatrix = {};
    for (let b = 0; b <= 3; b++) {
      for (let s = 0; s <= 2; s++) {
        countMatrix[`${b}-${s}`] = { count: `${b}-${s}`, balls: b, strikes: s, pitches: 0, strikesThrown: 0, swings: 0, whiffs: 0, inPlay: 0 };
      }
    }
    for (const p of pList) {
      const key = p.count_before;
      if (countMatrix[key]) {
        const c = countMatrix[key];
        c.pitches += 1;
        if (p.is_strike) c.strikesThrown += 1;
        if (p.is_swing) c.swings += 1;
        if (p.is_whiff) c.whiffs += 1;
        if (p.is_in_play) c.inPlay += 1;
      }
    }

    // Inning workload breakdown
    const inningMap = {};
    for (const p of pList) {
      const inn = Number(p.inning || 1);
      if (!inningMap[inn]) inningMap[inn] = { inning: inn, pitches: 0, strikes: 0, balls: 0, whiffs: 0 };
      inningMap[inn].pitches += 1;
      if (p.is_strike) inningMap[inn].strikes += 1;
      if (p.is_ball) inningMap[inn].balls += 1;
      if (p.is_whiff) inningMap[inn].whiffs += 1;
    }
    const byInning = Object.values(inningMap).sort((a, b) => a.inning - b.inning);

    // Spray & batted ball breakdown
    const sprayZones = {};
    const trajectoryMix = { GB: 0, LD: 0, FB: 0, PU: 0 };
    for (const pa of paList) {
      if (pa.batted_ball_type && trajectoryMix[pa.batted_ball_type] !== undefined) {
        trajectoryMix[pa.batted_ball_type] += 1;
      }
      if (pa.hit_location) {
        if (!sprayZones[pa.hit_location]) {
          sprayZones[pa.hit_location] = { zone: pa.hit_location, total: 0, hits: 0, outs: 0, xbh: 0 };
        }
        const z = sprayZones[pa.hit_location];
        z.total += 1;
        if (['1B', '2B', '3B', 'HR'].includes(pa.outcome_category)) z.hits += 1;
        else z.outs += 1;
        if (['2B', '3B', 'HR'].includes(pa.outcome_category)) z.xbh += 1;
      }
    }

    const teamObpDen = teamAB + teamBB + teamHBP + teamSF;
    const teamOBP = teamObpDen ? (teamH + teamBB + teamHBP) / teamObpDen : 0;
    const teamSLG = teamAB ? teamTB / teamAB : 0;

    return {
      kpis: {
        games: gList.length,
        plateAppearances: paList.length,
        totalPitches,
        totalStrikes,
        totalBalls,
        strikePct: totalPitches ? (totalStrikes / totalPitches) * 100 : 0,
        fpStrikePct: firstPitches.length ? (firstPitchStrikes / firstPitches.length) * 100 : 0,
        whiffPct: totalSwings ? (totalWhiffs / totalSwings) * 100 : 0,
        cswPct: totalPitches ? ((totalCalledStrikes + totalWhiffs) / totalPitches) * 100 : 0,
        pitchesPerPA: paList.length ? totalPitches / paList.length : 0,
        avgVelo,
        maxVelo,
        teamAVG: teamAB ? teamH / teamAB : 0,
        teamOBP,
        teamSLG,
        teamOPS: teamOBP + teamSLG,
        teamK: teamK,
        teamBB: teamBB,
        qabPct: paList.length ? (teamQAB / paList.length) * 100 : 0
      },
      pitchOutcomes: {
        'Called Strike': totalCalledStrikes,
        'Swinging Strike': totalWhiffs,
        'Foul': totalFouls,
        'In Play': totalInPlay,
        'Ball': totalBalls
      },
      pitchers,
      batters,
      countMatrix,
      byInning,
      sprayZones,
      trajectoryMix
    };
  }

  /**
   * Parse GameChanger Box Score pitching footnote lines such as:
   *   "Pitches-strikes: Mateo Alvarez 74-52, Cooper Hayes 28-19"
   *   "P-S: J. Smith 65-41"
   */
  function parsePitchingFootnotes(pageText) {
    const map = {};
    const text = String(pageText || '');
    const lines = text.split(/\r?\n/);
    for (const line of lines) {
      const m = line.match(/\b(?:pitches[- ]?strikes|p[- ]?s)\s*:\s*(.+)$/i);
      if (!m) continue;
      const entries = m[1].split(/[,;]+/);
      for (const entry of entries) {
        const em = entry.trim().match(/^(.+?)\s+(\d{1,3})\s*[-/]\s*(\d{1,3})\b/);
        if (em) {
          const name = cleanText(em[1]).toLowerCase();
          map[name] = { pitches: Number(em[2]), strikes: Number(em[3]) };
        }
      }
    }
    return map;
  }

  /**
   * Normalize raw box-score stat rows (from AG-Grid / HTML table DOM or GC JSON)
   * into a consistent schema for Google Sheets `Box_Score_Stats`.
   */
  function normalizeBoxScoreRows(rawRows, meta) {
    const m = meta || {};
    const out = [];
    for (const r of rawRows || []) {
      if (!r || typeof r !== 'object') continue;

      // Case-insensitive & whitespace-normalized key map
      const lowerMap = {};
      for (const [k, v] of Object.entries(r)) {
        if (v === undefined || v === null || v === '') continue;
        const norm = String(k).trim().toLowerCase().replace(/[\s_-]+/g, '');
        if (!(norm in lowerMap)) lowerMap[norm] = v;
      }

      const pick = (...keys) => {
        for (const k of keys) {
          const norm = String(k).trim().toLowerCase().replace(/[\s_-]+/g, '');
          if (lowerMap[norm] !== undefined && lowerMap[norm] !== '') return lowerMap[norm];
        }
        return '';
      };

      const player = cleanText(pick('player', 'name', 'playername', 'lineup', 'pitching', 'batter', 'pitcher'));
      if (!player || /^(total|totals|team|lineup|pitching|batting|player)$/i.test(player)) continue;

      const ip = pick('ip', 'inningspitched', 'inn');
      let pitches = pick('pitches', '#p', 'pc', 'pit', 'np', 'tp', 'p', 'pitchesthrown', 'totalpitches', 'pitchcount', 'pitchesseen', 'ps', 'numberofpitches');
      let strikes = pick('strikes', '#s', 'ts', 'str', 's', 'strikesthrown', 'totalstrikes', 'strikecount');

      // Handle combined "P-S" / "Pitches-Strikes" strings like "74-52"
      const psCombined = pick('ps', 'pitchesstrikes', 'pitchstrikes');
      if (typeof psCombined === 'string' && /^\d+\s*[-/]\s*\d+$/.test(psCombined.trim())) {
        const parts = psCombined.trim().split(/[-/]/);
        if (pitches === '' || pitches === psCombined) pitches = Number(parts[0].trim());
        if (strikes === '') strikes = Number(parts[1].trim());
      } else if (typeof pitches === 'string' && /^\d+\s*[-/]\s*\d+$/.test(pitches.trim())) {
        const parts = pitches.trim().split(/[-/]/);
        pitches = Number(parts[0].trim());
        if (strikes === '') strikes = Number(parts[1].trim());
      }

      const inferredGroup = r.stat_group || (ip !== '' || pick('er', 'era', 'np', '#p', 'bf') !== '' ? 'pitching' : 'batting');

      out.push({
        game_id: m.game_id || '',
        team_name: cleanText(m.team_name || r.team_name || m.team || r.team || ''),
        season_year: formatSeasonYear(m.season_year || m.season_name || r.season_year || '', m.season_year || r.season_year || '', m.game_date || ''),
        game_date: m.game_date || '',
        game_type: m.game_type || 'regular',
        team: r.team || m.team || m.team_name || '',
        stat_group: inferredGroup,
        player,
        pa: pick('pa', 'plateappearances'),
        ab: pick('ab', 'atbats'),
        r: pick('r', 'runs'),
        h: pick('h', 'hits'),
        rbi: pick('rbi'),
        bb: pick('bb', 'walks'),
        so: pick('so', 'k', 'strikeouts'),
        ip,
        er: pick('er', 'earnedruns'),
        pitches,
        strikes,
        extra_json: JSON.stringify(r)
      });
    }
    return out;
  }

  /**
   * Backfill any blank `pitches` / `strikes` fields in Box_Score_Stats using:
   *  1. Box Score footnote ("Pitches-strikes: Name 74-52") if available
   *  2. Aggregated pitch-by-pitch rows from the same game (matching pitcher or batter name)
   */
  function enrichBoxScoreWithPitches(boxRows, pitches, footnoteMap) {
    const fnMap = footnoteMap || {};
    const byPitcher = {};
    const byBatter = {};

    for (const p of pitches || []) {
      const pKey = cleanText(p.pitcher).toLowerCase();
      if (pKey) {
        if (!byPitcher[pKey]) byPitcher[pKey] = { pitches: 0, strikes: 0 };
        byPitcher[pKey].pitches += 1;
        if (p.is_strike) byPitcher[pKey].strikes += 1;
      }
      const bKey = cleanText(p.batter).toLowerCase();
      if (bKey) {
        if (!byBatter[bKey]) byBatter[bKey] = { pitches: 0, strikes: 0 };
        byBatter[bKey].pitches += 1;
        if (p.is_strike) byBatter[bKey].strikes += 1;
      }
    }

    const matchByName = (dict, playerName) => {
      const norm = cleanText(playerName).replace(/^#\d+\s*/, '').toLowerCase();
      if (!norm) return null;
      if (dict[norm]) return dict[norm];
      // Match abbreviated last-name forms like "M. Alvarez" vs "Mateo Alvarez"
      const parts = norm.split(/\s+/);
      const last = parts[parts.length - 1];
      const firstInit = parts[0] ? parts[0][0] : '';
      for (const [k, v] of Object.entries(dict)) {
        const kp = k.split(/\s+/);
        if (kp[kp.length - 1] === last && (!firstInit || !kp[0] || kp[0][0] === firstInit)) {
          return v;
        }
      }
      return null;
    };

    return (boxRows || []).map((row) => {
      const copy = { ...row };
      const hasP = copy.pitches !== '' && copy.pitches !== null && copy.pitches !== undefined;
      const hasS = copy.strikes !== '' && copy.strikes !== null && copy.strikes !== undefined;
      if (hasP && hasS) return copy;

      if (copy.stat_group === 'pitching') {
        const fromFn = matchByName(fnMap, copy.player);
        const fromLog = matchByName(byPitcher, copy.player);
        const src = fromFn || fromLog;
        if (src) {
          if (!hasP) copy.pitches = src.pitches;
          if (!hasS) copy.strikes = src.strikes;
        }
      } else {
        const fromLog = matchByName(byBatter, copy.player);
        if (fromLog) {
          if (!hasP) copy.pitches = fromLog.pitches;
          if (!hasS) copy.strikes = fromLog.strikes;
        }
      }
      return copy;
    });
  }

  /**
   * Extract box-score player stat rows from intercepted GameChanger JSON payloads.
   */
  function parseBoxScorePayloads(payloads, meta) {
    const playerMap = buildPlayerMap(payloads);
    const rawRows = [];

    for (const entry of payloads || []) {
      const url = String(entry.url || '');
      const data = entry.data || entry;
      if (!data || typeof data !== 'object') continue;
      if (!/boxscore|stats|player-stats/i.test(url) && !data.groups && !data.players && !data.batting && !data.pitching) {
        continue;
      }

      const visit = (node, teamHint, groupHint, depth) => {
        if (!node || typeof node !== 'object' || depth > 7) return;
        if (Array.isArray(node)) {
          for (const item of node) visit(item, teamHint, groupHint, depth + 1);
          return;
        }
        const nextTeam = node.team_name || node.teamName || (node.team && node.team.name) || teamHint;
        const cat = String(node.category || node.stat_group || node.type || '').toLowerCase();
        const nextGroup = /pitch/.test(cat) ? 'pitching' : (/bat|lineup|offens/.test(cat) ? 'batting' : groupHint);

        if ((node.player_id || node.playerId || node.player_name) && (node.stats || node.AB !== undefined || node.IP !== undefined || node.H !== undefined)) {
          const statsObj = node.stats && typeof node.stats === 'object' ? node.stats : node;
          const pName =
            (node.player_id && playerMap[node.player_id]) ||
            (node.playerId && playerMap[node.playerId]) ||
            node.player_name ||
            node.name ||
            '';
          if (pName) {
            rawRows.push({
              ...statsObj,
              player: pName,
              team: nextTeam || '',
              stat_group: nextGroup || ''
            });
          }
          return;
        }

        for (const [k, v] of Object.entries(node)) {
          const g = /pitch/i.test(k) ? 'pitching' : (/bat|lineup/i.test(k) ? 'batting' : nextGroup);
          visit(v, nextTeam, g, depth + 1);
        }
      };

      visit(data, '', '', 0);
    }

    return normalizeBoxScoreRows(rawRows, meta);
  }

  const SCRIMMAGE_PATTERN = /\b(scrimmage|scrim|exhibition|intrasquad|intra-squad)\b/i;
  const NON_GAME_TEXT_PATTERN = /\b(practice|batting practice|bullpen|workout|conditioning|meeting|tryout|clinic|camp|fundraiser|picture day|team dinner|uniform|other event)\b/i;

  /**
   * Determine if a GameChanger schedule/game object or text is a scrimmage.
   */
  function detectScrimmage(item, ev, textHint) {
    const obj = item || {};
    const e = ev || obj;
    if (e.is_scrimmage === true || obj.is_scrimmage === true || e.scrimmage === true || obj.scrimmage === true) {
      return true;
    }
    if (obj.pregame_data && (obj.pregame_data.scrimmage === true || obj.pregame_data.is_scrimmage === true)) {
      return true;
    }
    const subTypes = []
      .concat(e.sub_type || [])
      .concat(obj.sub_type || [])
      .concat(e.sub_types || [])
      .concat(e.tags || [])
      .concat(e.game_type || [])
      .concat(obj.game_type || [])
      .concat(obj.pregame_data && obj.pregame_data.game_type ? [obj.pregame_data.game_type] : [])
      .join(' ');
    if (SCRIMMAGE_PATTERN.test(subTypes)) return true;

    const textCombined = [
      e.title,
      e.notes,
      e.opponent_name,
      obj.pregame_data && obj.pregame_data.opponent_name,
      textHint
    ]
      .filter(Boolean)
      .join(' ');
    return SCRIMMAGE_PATTERN.test(textCombined);
  }

  /**
   * Extract ONLY GameChanger "game" entries from intercepted /schedule & /game-summaries payloads,
   * strictly excluding practices/other events and classifying scrimmages vs regular games.
   *
   * Returns { games: [...], excludedIds: [...] }
   */
  function extractScheduleFromPayloads(payloads, currentUrl) {
    const gamesById = new Map();
    const excludedIds = new Set();
    const teamMatch = String(currentUrl || '').match(/\/teams\/([a-zA-Z0-9_-]+)/);
    const teamId = teamMatch ? teamMatch[1] : '';
    const teamSeason = extractTeamSeasonFromPayloads(payloads, { url: currentUrl, team_id: teamId });

    for (const entry of payloads || []) {
      const url = String(entry.url || '');
      const data = entry.data || entry;
      if (!/schedule|game-summaries|events|games/i.test(url)) continue;

      const isGameSummaryEndpoint = /game-summaries|\/games(\?|$|\/)/i.test(url);

      const list = Array.isArray(data)
        ? data
        : (data && (
            Array.isArray(data.events) ? data.events :
            Array.isArray(data.games) ? data.games :
            Array.isArray(data.game_summaries) ? data.game_summaries :
            Array.isArray(data.items) ? data.items : []
          ));

      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const ev = item.event || item;
        const id = String(ev.id || ev.event_id || item.event_id || ev.game_id || item.game_id || '').trim();
        if (!id || id.length < 6) continue;

        const rawType = String(ev.event_type || item.event_type || ev.type || item.type || '').trim().toLowerCase();
        const status = String(ev.status || item.status || '').trim().toLowerCase();

        // Strictly exclude anything GameChanger classifies as non-game (practice, other, meeting, etc.)
        if (rawType) {
          const isExplicitGame = rawType === 'game' || rawType === 'scrimmage';
          if (!isExplicitGame) {
            excludedIds.add(id);
            gamesById.delete(id);
            continue;
          }
        } else if (!isGameSummaryEndpoint) {
          // If no event_type on a generic schedule/events payload, exclude obvious non-games
          const titleCheck = String(ev.title || ev.name || '');
          if (NON_GAME_TEXT_PATTERN.test(titleCheck)) {
            excludedIds.add(id);
            continue;
          }
          // Require some game-like structure (pregame_data, opponent, score, or game_stream)
          const hasGameFields = Boolean(
            item.pregame_data ||
            ev.opponent_name ||
            item.opponent_team ||
            item.game_stream ||
            item.home_away ||
            item.own_score !== undefined ||
            item.opponent_score !== undefined
          );
          if (!hasGameFields) {
            excludedIds.add(id);
            continue;
          }
        }

        if (/cancel/.test(status)) {
          excludedIds.add(id);
          gamesById.delete(id);
          continue;
        }

        if (excludedIds.has(id)) continue;

        const isScrimmage = detectScrimmage(item, ev, rawType === 'scrimmage' ? 'scrimmage' : '');
        const gameType = isScrimmage ? 'scrimmage' : 'regular';

        const startRaw =
          (ev.start && ev.start.datetime) ||
          ev.start_ts ||
          ev.start_time ||
          ev.date ||
          item.last_scoring_update ||
          '';
        const startDate = startRaw ? new Date(startRaw) : null;
        const isPast = startDate && !isNaN(startDate.getTime()) ? startDate.getTime() < Date.now() : false;
        const hasScore =
          (item.pregame_data && item.pregame_data.score !== undefined) ||
          ev.score !== undefined ||
          item.own_score !== undefined ||
          item.opponent_score !== undefined ||
          item.home_score !== undefined ||
          item.away_score !== undefined ||
          /final|complete|finished/.test(status);

        const opponent =
          (item.pregame_data && item.pregame_data.opponent_name) ||
          (item.opponent_team && item.opponent_team.name) ||
          ev.opponent_name ||
          ev.title ||
          'Game';

        const gameUrl = teamId
          ? `https://web.gc.com/teams/${teamId}/schedule/${id}`
          : `https://web.gc.com/games/${id}`;

        const gameDateStr = (startDate && !isNaN(startDate.getTime()) ? startDate.toISOString().slice(0, 10) : '');
        const prev = gamesById.get(id);
        gamesById.set(id, {
          gameId: id,
          url: (prev && prev.url) || gameUrl,
          title: cleanText(opponent) || (prev && prev.title) || 'Game',
          date: gameDateStr || (prev && prev.date) || '',
          teamName: teamSeason.team_name || (prev && prev.teamName) || '',
          seasonYear: teamSeason.season_year || formatSeasonYear('', '', gameDateStr) || (prev && prev.seasonYear) || '',
          isCompleted: Boolean(hasScore || isPast || (prev && prev.isCompleted)),
          eventType: 'game',
          isScrimmage: Boolean(isScrimmage || (prev && prev.isScrimmage)),
          gameType: (isScrimmage || (prev && prev.isScrimmage)) ? 'scrimmage' : gameType
        });
      }
    }

    return {
      games: Array.from(gamesById.values()),
      excludedIds: Array.from(excludedIds),
      teamName: teamSeason.team_name,
      seasonYear: teamSeason.season_year
    };
  }

  /**
   * Convert an array of objects to RFC-4180 CSV.
   */
  function toCSV(rows, columns) {
    if (!rows || rows.length === 0) return '';
    const cols = columns || Object.keys(rows[0]);
    const escapeCell = (val) => {
      if (val === null || val === undefined) return '';
      const s = String(val);
      if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
      return s;
    };
    const header = cols.map(escapeCell).join(',');
    const body = rows.map((r) => cols.map((c) => escapeCell(r[c])).join(',')).join('\r\n');
    return `${header}\r\n${body}`;
  }

  return {
    SCHEMA_VERSION,
    isOutcomeSentence,
    extractPitcherFromText,
    formatSeasonYear,
    extractTeamSeasonFromPayloads,
    stampTeamAndSeason,
    classifyPitch,
    classifyOutcome,
    extractBatterName,
    extractBattedBallType,
    extractHitLocation,
    extractPitchType,
    extractVelocity,
    resolveTemplate,
    buildPlayerMap,
    parseGameChangerPayloads,
    parsePlayByPlayText,
    parsePitchingFootnotes,
    normalizeBoxScoreRows,
    enrichBoxScoreWithPitches,
    parseBoxScorePayloads,
    detectScrimmage,
    extractScheduleFromPayloads,
    computeAnalytics,
    toCSV
  };
});
