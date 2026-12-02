/**
 * ISOLATED-world content script for web.gc.com
 *
 * - Collects passively intercepted JSON payloads from page-hook.js
 * - Discovers games on a team's Schedule tab for automated batch capture
 * - Extracts Play-by-Play / Pitch-by-Pitch AND Box Score / Game Stats (API JSON + DOM/AG-Grid fallback)
 * - Injects a lightweight floating capture pill on Schedule and Game pages
 */
(function () {
  'use strict';

  const MESSAGE_SOURCE = 'GC_PITCH_SYNC_NET';
  const MAX_CAPTURED_PAYLOADS = 250;
  const extApi = typeof browser !== 'undefined' ? browser : chrome;

  const NON_GAME_TEXT = /\b(practice|batting practice|bullpen|workout|conditioning|meeting|tryout|clinic|camp|fundraiser|picture day|team dinner|uniform|other event|cancelled|canceled)\b/i;
  const POSITIVE_GAME_TEXT = /\b(vs\.?|at\s+[A-Z]|@|[WLT]\s*\d+\s*[-–]\s*\d+|\d+\s*[-–]\s*\d+|final|scrimmage|game\b)/i;
  const SCRIMMAGE_TEXT = /\b(scrimmage|scrim|exhibition|intrasquad|intra-squad)\b/i;

  const capturedPayloads = [];
  const teamMetaCache = new Map(); // teamId -> { team_name, season_year }
  let lastUrl = window.location.href;

  function extractGameIdFromUrl(url) {
    const m = String(url || '').match(/\/(?:schedule|games|event|game)\/([a-zA-Z0-9_-]{8,})/);
    return m ? m[1] : '';
  }

  function extractTeamIdFromUrl(url) {
    const m = String(url || '').match(/\/teams\/([a-zA-Z0-9_-]+)/);
    return m ? m[1] : '';
  }

  function isOnScheduleListPage() {
    const p = window.location.pathname || '';
    return /\/schedule\/?$/i.test(p) || (/\/schedule\b/i.test(p) && !extractGameIdFromUrl(window.location.href));
  }

  function resetIfGameChanged() {
    const current = window.location.href;
    if (extractGameIdFromUrl(current) !== extractGameIdFromUrl(lastUrl)) {
      capturedPayloads.length = 0;
    }
    lastUrl = current;
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function cacheTeamMetaFromRecord(record) {
    if (!record || !window.GCParser || typeof window.GCParser.extractTeamSeasonFromPayloads !== 'function') return;
    const urlTeamId = extractTeamIdFromUrl(window.location.href) || extractTeamIdFromUrl(record.url);
    const extracted = window.GCParser.extractTeamSeasonFromPayloads([record], {
      url: window.location.href,
      team_id: urlTeamId
    });
    const key = extracted.team_id || urlTeamId || '_active';
    if (extracted.team_name || extracted.season_year) {
      const prev = teamMetaCache.get(key) || {};
      teamMetaCache.set(key, {
        team_name: extracted.team_name || prev.team_name || '',
        season_year: extracted.season_year || prev.season_year || ''
      });
    }
  }

  function extractTeamSeasonContext(gameDateFallback) {
    const url = window.location.href;
    const teamId = extractTeamIdFromUrl(url);
    const cached = (teamId && teamMetaCache.get(teamId)) || teamMetaCache.get('_active') || {};

    let apiTeam = '';
    let apiSeason = '';
    if (window.GCParser && typeof window.GCParser.extractTeamSeasonFromPayloads === 'function') {
      const res = window.GCParser.extractTeamSeasonFromPayloads(capturedPayloads, {
        url,
        team_id: teamId,
        game_date: gameDateFallback || ''
      });
      apiTeam = res.team_name || '';
      apiSeason = res.season_year || '';
    }

    let domTeam = '';
    let domSeason = '';

    // Look for team name in breadcrumb/header links pointing to /teams/<teamId>
    if (teamId) {
      const teamLink = document.querySelector(`a[href*="/teams/${teamId}"]`);
      if (teamLink) {
        const txt = (teamLink.textContent || '').replace(/\s+/g, ' ').trim();
        if (txt && txt.length >= 2 && txt.length <= 64 && !/^(schedule|team|roster|stats|plays|video|home|back)$/i.test(txt)) {
          domTeam = txt;
        }
      }
    }

    const headerEls = Array.from(
      document.querySelectorAll('header h1, header h2, nav a, [data-testid*="team-name"], [class*="TeamHeader"], [class*="Season"]')
    );
    const headerTexts = headerEls
      .map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    const headerJoined = `${document.title || ''} ${headerTexts.join(' ')} ${(document.body && document.body.textContent || '').slice(0, 1200)}`;

    const seasonMatch =
      headerJoined.match(/\b(Spring|Summer|Fall|Autumn|Winter)\s*[-–/]?\s*(20\d{2})\b/i) ||
      headerJoined.match(/\b(20\d{2})\s*[-–/]?\s*(Spring|Summer|Fall|Autumn|Winter)\b/i);
    if (seasonMatch) {
      const sWord = /20\d{2}/.test(seasonMatch[1]) ? seasonMatch[2] : seasonMatch[1];
      const yWord = /20\d{2}/.test(seasonMatch[1]) ? seasonMatch[1] : seasonMatch[2];
      domSeason = window.GCParser && window.GCParser.formatSeasonYear
        ? window.GCParser.formatSeasonYear(sWord, yWord, gameDateFallback)
        : `${sWord} ${yWord}`;
    }

    if (!domTeam && isOnScheduleListPage()) {
      const h1 = document.querySelector('h1, [class*="TeamName"]');
      const h1Txt = h1 ? (h1.textContent || '').replace(/\s+/g, ' ').trim() : '';
      if (h1Txt && h1Txt.length >= 2 && h1Txt.length <= 64 && !/^(schedule|events|games)$/i.test(h1Txt)) {
        domTeam = h1Txt;
      }
    }

    const teamName = apiTeam || cached.team_name || domTeam || '';
    const rawSeason = apiSeason || cached.season_year || domSeason || '';
    const seasonYear = window.GCParser && window.GCParser.formatSeasonYear
      ? window.GCParser.formatSeasonYear(rawSeason, rawSeason, gameDateFallback || '')
      : rawSeason;

    if (teamId && (teamName || seasonYear)) {
      teamMetaCache.set(teamId, { team_name: teamName, season_year: seasonYear });
    }

    return { team_id: teamId, team_name: teamName, season_year: seasonYear };
  }

  // Receive passive API payloads from MAIN-world page-hook.js
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const msg = event.data;
    if (!msg || msg.source !== MESSAGE_SOURCE) return;

    resetIfGameChanged();

    const idx = capturedPayloads.findIndex((p) => p.url === msg.url);
    const record = {
      url: msg.url,
      capturedAt: msg.capturedAt,
      data: msg.data
    };
    if (idx >= 0) capturedPayloads[idx] = record;
    else capturedPayloads.push(record);

    if (/\/teams\b|\/schedule\b|\/game-summaries\b/i.test(String(msg.url || ''))) {
      cacheTeamMetaFromRecord(record);
    }

    if (capturedPayloads.length > MAX_CAPTURED_PAYLOADS) {
      capturedPayloads.shift();
    }
    updateFloatingBadge();
  });

  /**
   * Discover ONLY GameChanger "game" entries on the current Schedule tab,
   * strictly excluding practices/other events and classifying scrimmages vs regular games.
   */
  function discoverScheduleGames(accumulatedMap, excludedSet) {
    const byId = accumulatedMap || new Map();
    const excluded = excludedSet || new Set();
    const teamCtx = extractTeamSeasonContext('');

    // 1. Authoritative source: passively captured /schedule & /game-summaries JSON
    if (window.GCParser && typeof window.GCParser.extractScheduleFromPayloads === 'function') {
      const apiRes = window.GCParser.extractScheduleFromPayloads(capturedPayloads, window.location.href);
      for (const exId of apiRes.excludedIds || []) {
        excluded.add(exId);
        byId.delete(exId);
      }
      for (const g of apiRes.games || []) {
        if (!g.gameId || excluded.has(g.gameId)) continue;
        const prev = byId.get(g.gameId);
        const isScrim = Boolean(g.isScrimmage || (prev && prev.isScrimmage));
        byId.set(g.gameId, {
          ...(prev || {}),
          ...g,
          teamName: g.teamName || teamCtx.team_name || (prev && prev.teamName) || '',
          seasonYear: g.seasonYear || teamCtx.season_year || (prev && prev.seasonYear) || '',
          isScrimmage: isScrim,
          gameType: isScrim ? 'scrimmage' : 'regular'
        });
      }
    }

    // 2. Rendered DOM links on the Schedule page (strictly filtered to real/scrimmage games only)
    const anchors = Array.from(document.querySelectorAll('a[href]'));
    for (const a of anchors) {
      const href = a.getAttribute('href') || '';
      const fullUrl = new URL(href, window.location.origin).href;
      if (!fullUrl.startsWith('https://web.gc.com/')) continue;

      const gameId = extractGameIdFromUrl(fullUrl);
      if (!gameId || excluded.has(gameId)) continue;

      const canonicalUrl = fullUrl.replace(/\/(plays|box-score|boxscore|stats|video|highlights|lineup)\/?(?:\?.*)?$/i, '');
      const cardEl = a.closest('li, article, [role="listitem"], [class*="Event"], [class*="Schedule"]') || a;
      const text = (cardEl.textContent || a.textContent || '').replace(/\s+/g, ' ').trim();

      // If not already verified by GC API JSON, apply strict game-only DOM filtering
      const alreadyVerifiedByApi = byId.has(gameId);
      if (!alreadyVerifiedByApi) {
        if (NON_GAME_TEXT.test(text) && !SCRIMMAGE_TEXT.test(text)) {
          excluded.add(gameId);
          continue;
        }
        if (!POSITIVE_GAME_TEXT.test(text)) {
          continue;
        }
      }

      const isScrimmage = SCRIMMAGE_TEXT.test(text);
      const looksCompleted =
        /\b([WLT]\s*\d+\s*[-–]\s*\d+|\d+\s*[-–]\s*\d+|final)\b/i.test(text) ||
        /\b(win|loss|tie)\b/i.test(text);

      const dateMatch = text.match(/\b((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2}(?:,?\s+\d{4})?)\b/i);
      let dateStr = '';
      if (dateMatch) {
        const parsed = new Date(/\d{4}/.test(dateMatch[1]) ? dateMatch[1] : `${dateMatch[1]}, ${new Date().getFullYear()}`);
        if (!isNaN(parsed.getTime())) dateStr = parsed.toISOString().slice(0, 10);
      }

      const fallbackSeason = teamCtx.season_year || (dateStr ? dateStr.slice(0, 4) : '');

      if (!byId.has(gameId)) {
        byId.set(gameId, {
          gameId,
          url: canonicalUrl,
          title: text.slice(0, 72) || `Game ${gameId.slice(0, 8)}`,
          date: dateStr,
          teamName: teamCtx.team_name || '',
          seasonYear: fallbackSeason,
          isCompleted: looksCompleted,
          eventType: 'game',
          isScrimmage,
          gameType: isScrimmage ? 'scrimmage' : 'regular'
        });
      } else {
        const existing = byId.get(gameId);
        if (looksCompleted) existing.isCompleted = true;
        if (isScrimmage) {
          existing.isScrimmage = true;
          existing.gameType = 'scrimmage';
        }
        if (!existing.title && text) existing.title = text.slice(0, 72);
        if (!existing.date && dateStr) existing.date = dateStr;
        if (!existing.teamName && teamCtx.team_name) existing.teamName = teamCtx.team_name;
        if (!existing.seasonYear && fallbackSeason) existing.seasonYear = fallbackSeason;
        existing.url = canonicalUrl;
      }
    }

    return Array.from(byId.values());
  }

  /**
   * Gently scroll through virtualized / lazy-loaded Schedule lists to collect
   * EVERY game on the team's schedule (solving partial 8/20 captures).
   */
  async function discoverFullScheduleWithScroll() {
    const byId = new Map();
    const excluded = new Set();

    discoverScheduleGames(byId, excluded);

    // Find scrollable container (either main/list container or window)
    const scrollCandidates = [
      document.querySelector('[class*="Schedule"] [style*="overflow"]'),
      document.querySelector('main'),
      document.scrollingElement || document.documentElement
    ].filter(Boolean);

    const scroller =
      scrollCandidates.find((el) => el.scrollHeight > el.clientHeight + 80) ||
      document.scrollingElement ||
      document.documentElement;

    const origScrollTop = scroller.scrollTop;
    let lastCount = byId.size;
    let stagnantSteps = 0;

    for (let step = 0; step < 18; step++) {
      // Click any "Show more" / "Load more" / "Past events" button if present
      const btns = Array.from(document.querySelectorAll('button'));
      for (const b of btns) {
        const lbl = (b.textContent || '').trim();
        if (/^(load more|show more|view more|see more|past games|older)$/i.test(lbl)) {
          b.click();
          await sleep(600);
        }
      }

      const nextTop = Math.min(scroller.scrollHeight, scroller.scrollTop + Math.max(550, scroller.clientHeight * 0.85));
      const atBottom = nextTop >= scroller.scrollHeight - 4 && scroller.scrollTop >= scroller.scrollHeight - scroller.clientHeight - 4;
      scroller.scrollTop = nextTop;
      if (scroller === document.documentElement || scroller === document.body) {
        window.scrollTo(0, nextTop);
      }

      await sleep(450);
      discoverScheduleGames(byId, excluded);

      if (byId.size === lastCount) {
        stagnantSteps += 1;
      } else {
        lastCount = byId.size;
        stagnantSteps = 0;
      }

      if (atBottom && stagnantSteps >= 2) break;
    }

    // Restore user's scroll position cleanly
    scroller.scrollTop = origScrollTop;
    if (scroller === document.documentElement || scroller === document.body) {
      window.scrollTo(0, origScrollTop);
    }

    return Array.from(byId.values());
  }

  /**
   * Infer team names, game date, and scrimmage flag from the rendered game page header.
   */
  function extractPageMetadata() {
    const title = document.title || '';
    const url = window.location.href;
    const gameId = extractGameIdFromUrl(url);

    let awayTeam = '';
    let homeTeam = '';
    let gameDate = new Date().toISOString().slice(0, 10);

    const candidates = [
      ...Array.from(document.querySelectorAll('h1, h2, [data-testid*="team"], [class*="TeamName"], [class*="scoreboard"]'))
        .map((el) => (el.textContent || '').trim())
        .filter(Boolean),
      title
    ];

    for (const text of candidates) {
      const m = text.match(/([A-Za-z0-9 .'-]{2,32})\s+(?:vs\.?|at|@)\s+([A-Za-z0-9 .'-]{2,32})/i);
      if (m) {
        awayTeam = m[1].trim();
        homeTeam = m[2].replace(/\s*[-|].*$/, '').trim();
        break;
      }
    }

    const bodySnippet = (document.body && document.body.textContent || '').slice(0, 1500);
    const dateMatch = bodySnippet.match(/\b((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2},?\s+\d{4}|\d{4}-\d{2}-\d{2})\b/i);
    if (dateMatch) {
      const d = new Date(dateMatch[1]);
      if (!isNaN(d.getTime())) gameDate = d.toISOString().slice(0, 10);
    }

    let isScrimmage = SCRIMMAGE_TEXT.test(`${title} ${bodySnippet.slice(0, 500)}`);
    if (!isScrimmage && window.GCParser && typeof window.GCParser.detectScrimmage === 'function') {
      for (const p of capturedPayloads) {
        if (window.GCParser.detectScrimmage(p.data, p.data && p.data.event, '')) {
          isScrimmage = true;
          break;
        }
      }
    }

    const teamSeason = extractTeamSeasonContext(gameDate);

    return {
      game_id: gameId,
      team_id: teamSeason.team_id || '',
      team_name: teamSeason.team_name || '',
      season_year: teamSeason.season_year || (gameDate ? gameDate.slice(0, 4) : ''),
      away_team: awayTeam || 'Away Team',
      home_team: homeTeam || 'Home Team',
      game_date: gameDate,
      is_scrimmage: isScrimmage,
      game_type: isScrimmage ? 'scrimmage' : 'regular',
      source_url: url
    };
  }

  function extractPlaysTextFromDOM() {
    const selectors = [
      '[data-testid*="plays"]',
      '[data-testid*="play-by-play"]',
      '[class*="PlayByPlay"]',
      '[class*="PlaysList"]',
      '[class*="plays-list"]',
      'main'
    ];

    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el) {
        const text = (el.innerText || '').trim();
        if (/\b(top|bottom)\s+\d+(?:st|nd|rd|th)?\b/i.test(text) || /\b(ball\s*1|strike\s*1|singles|grounds out|walks|strikes out)\b/i.test(text)) {
          return text;
        }
      }
    }

    return (document.body && document.body.innerText) || '';
  }

  /**
   * Extract Box Score / Game Stats rows from AG-Grid components or HTML <table> elements.
   */
  function extractBoxScoreFromDOM(meta) {
    const rawRows = [];

    const grids = Array.from(document.querySelectorAll('[role="grid"], .ag-root-wrapper'));
    for (const grid of grids) {
      const heading = grid.previousElementSibling && grid.previousElementSibling.textContent
        ? grid.previousElementSibling.textContent.trim()
        : '';
      const groupHint = /pitch/i.test(heading) ? 'pitching' : (/bat|lineup/i.test(heading) ? 'batting' : '');

      const rows = Array.from(grid.querySelectorAll('[role="row"][row-index], .ag-row'));
      for (const row of rows) {
        const cells = Array.from(row.querySelectorAll('[role="gridcell"][col-id], [col-id]'));
        if (!cells.length) continue;
        const obj = { stat_group: groupHint };
        let firstVal = '';
        for (const cell of cells) {
          const colId = (cell.getAttribute('col-id') || '').trim();
          const val = (cell.textContent || '').replace(/\s+/g, ' ').trim();
          if (!colId) continue;
          if (!firstVal && val) firstVal = val;
          obj[colId] = val;
        }
        if (!obj.player && !obj.name && firstVal) {
          obj.player = firstVal;
        }
        rawRows.push(obj);
      }
    }

    const tables = Array.from(document.querySelectorAll('table'));
    for (const table of tables) {
      const headers = Array.from(table.querySelectorAll('thead th, tr:first-child th'))
        .map((th) => (th.textContent || '').replace(/\s+/g, ' ').trim());
      if (headers.length < 3) continue;

      const isPitchingTable = headers.some((h) => /^(IP|ER|ERA|#P|NP)$/i.test(h));
      const bodyRows = Array.from(table.querySelectorAll('tbody tr'));
      for (const tr of bodyRows) {
        const tds = Array.from(tr.querySelectorAll('td')).map((td) => (td.textContent || '').replace(/\s+/g, ' ').trim());
        if (tds.length < 3) continue;
        const obj = { stat_group: isPitchingTable ? 'pitching' : 'batting', player: tds[0] };
        for (let i = 0; i < Math.min(headers.length, tds.length); i++) {
          if (headers[i]) obj[headers[i]] = tds[i];
        }
        rawRows.push(obj);
      }
    }

    return window.GCParser ? window.GCParser.normalizeBoxScoreRows(rawRows, meta) : [];
  }

  /**
   * Poll until the React SPA renders game tabs, Plays content, or receives GC API JSON.
   */
  async function waitForGameContent(timeoutMs = 9000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const hasApi = capturedPayloads.some((p) => /plays|events|boxscore|stats|game-stream/i.test(p.url || ''));
      const hasTab = Array.from(document.querySelectorAll('[role="tab"], a, button')).some((el) =>
        /^(plays|box\s*score|game\s*stats|stats)$/i.test((el.textContent || '').trim())
      );
      if (hasApi || hasTab) return true;
      await sleep(400);
    }
    return false;
  }

  async function clickGameSubTab(targetKind) {
    const pattern =
      targetKind === 'plays'
        ? /^(plays|play[- ]by[- ]play)$/i
        : /^(box\s*score|game\s*stats|stats)$/i;

    const candidates = Array.from(document.querySelectorAll('[role="tab"], a, button'));
    for (const el of candidates) {
      const label = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (pattern.test(label)) {
        el.click();
        // Wait for tab panel data to arrive (up to 4s)
        const waitStart = Date.now();
        while (Date.now() - waitStart < 4000) {
          await sleep(450);
          if (targetKind === 'plays') {
            if (capturedPayloads.some((p) => /plays|events/i.test(p.url || ''))) break;
            const mainTxt = ((document.querySelector('main') || document.body)?.textContent || '').slice(0, 6000);
            if (/\b(top|bottom)\s+\d+(?:st|nd|rd|th)?\b/i.test(mainTxt)) break;
          } else {
            if (capturedPayloads.some((p) => /boxscore|stats/i.test(p.url || ''))) break;
            if (document.querySelector('[role="grid"] [col-id], table tbody tr')) break;
          }
        }
        return true;
      }
    }
    return false;
  }

  function captureBoxScoreStats(meta, pitches) {
    let rows = [];
    if (window.GCParser && capturedPayloads.length > 0) {
      rows = window.GCParser.parseBoxScorePayloads(capturedPayloads, meta);
    }
    if (!rows.length) {
      rows = extractBoxScoreFromDOM(meta);
    }
    if (window.GCParser && rows.length) {
      const pageText = (document.querySelector('main') || document.body)?.innerText || '';
      const footnoteMap = window.GCParser.parsePitchingFootnotes(pageText);
      rows = window.GCParser.enrichBoxScoreWithPitches(rows, pitches || [], footnoteMap);
    }
    return rows;
  }

  function hasIncompletePitches(data) {
    if (!data) return true;
    const paN = (data.plateAppearances || []).length;
    const pitchN = (data.pitches || []).length;
    if (pitchN === 0) return true;
    // Every plate appearance has at least 1 pitch; fewer pitches than PAs means pitch data is incomplete
    if (paN > 0 && pitchN < paN) return true;
    return false;
  }

  /**
   * Expand collapsed pitch-by-pitch drawers on the Plays tab (if any) so DOM fallback sees every pitch.
   */
  async function expandCollapsedPitchRows() {
    const skipLabel = /\b(video|clip|highlight|share|edit|delete|close|back|box\s*score|stats|lineup|roster|schedule|settings|sign out)\b/i;
    const candidates = Array.from(
      document.querySelectorAll(
        'button[aria-expanded="false"], [role="button"][aria-expanded="false"], details:not([open]) > summary, [data-testid*="play"] button, [class*="PlayCard"] button, [class*="Accordion"] button'
      )
    );
    const seen = new Set();
    let clicked = 0;
    for (const btn of candidates) {
      if (clicked >= 200) break;
      if (seen.has(btn)) continue;
      seen.add(btn);
      if (btn.disabled || btn.getAttribute('aria-expanded') === 'true') continue;
      const txt = (btn.textContent || '').replace(/\s+/g, ' ').trim();
      if (skipLabel.test(txt)) continue;
      const isExplicitExpander = btn.getAttribute('aria-expanded') === 'false' || btn.tagName === 'SUMMARY';
      if (isExplicitExpander || /pitch|play|detail|inning|view|show|expand|sequence/i.test(txt) || txt === '') {
        try {
          btn.click();
          clicked += 1;
        } catch (_) {}
      }
    }
    if (clicked > 0) {
      await sleep(650);
    }
  }

  function sumBoxScorePitchingPitches(boxRows) {
    let total = 0;
    for (const r of boxRows || []) {
      if (r.stat_group === 'pitching') {
        const n = Number(r.pitches);
        if (!isNaN(n) && n > 0) total += n;
      }
    }
    return total;
  }

  function captureCurrentGame(preferMode) {
    const meta = extractPageMetadata();
    let result = null;

    if (preferMode !== 'dom' && capturedPayloads.length > 0 && window.GCParser) {
      const apiParsed = window.GCParser.parseGameChangerPayloads(capturedPayloads, meta);
      if (apiParsed && (apiParsed.plateAppearances.length > 0 || apiParsed.pitches.length > 0)) {
        result = apiParsed;
      }
    }

    // Fallback or pitch supplement from rendered Plays DOM when API returned 0 or incomplete pitches
    if (window.GCParser && hasIncompletePitches(result)) {
      const domText = extractPlaysTextFromDOM();
      const domParsed = window.GCParser.parsePlayByPlayText(domText, {
        ...meta,
        source: 'gc-dom-plays'
      });
      if (!result && domParsed && (domParsed.plateAppearances.length > 0 || domParsed.pitches.length > 0)) {
        result = domParsed;
      } else if (result && domParsed && domParsed.pitches.length > result.pitches.length) {
        if (domParsed.plateAppearances.length >= Math.floor(result.plateAppearances.length * 0.7)) {
          // Adopt linked DOM PAs + pitches while keeping authoritative API game metadata
          result.plateAppearances = domParsed.plateAppearances;
          result.pitches = domParsed.pitches;
          result.game.total_pa = domParsed.plateAppearances.length;
          result.game.total_pitches = domParsed.pitches.length;
          result.game.source = 'gc-dom-plays';
        } else {
          result.pitches = domParsed.pitches;
          if (result.plateAppearances.length === 0) {
            result.plateAppearances = domParsed.plateAppearances;
          }
          result.game.total_pitches = domParsed.pitches.length;
        }
      }
    }

    const gameMeta = result && result.game
      ? {
          ...result.game,
          team_name: result.game.team_name || meta.team_name,
          season_year: result.game.season_year || meta.season_year,
          game_type: meta.game_type,
          is_scrimmage: meta.is_scrimmage
        }
      : meta;
    const boxScoreStats = captureBoxScoreStats(gameMeta, result ? result.pitches : []);

    if (!result && boxScoreStats.length > 0) {
      const boxPitchTotal = sumBoxScorePitchingPitches(boxScoreStats);
      result = {
        schemaVersion: window.GCParser ? window.GCParser.SCHEMA_VERSION : '1.0.0',
        game: {
          game_id: meta.game_id || `gc-box-${Date.now()}`,
          team_name: meta.team_name || '',
          season_year: meta.season_year || (meta.game_date ? meta.game_date.slice(0, 4) : ''),
          game_date: meta.game_date,
          game_type: meta.game_type,
          is_scrimmage: meta.is_scrimmage,
          away_team: meta.away_team,
          home_team: meta.home_team,
          away_score: 0,
          home_score: 0,
          innings: 0,
          total_pa: 0,
          total_pitches: boxPitchTotal,
          source: 'gc-box-score',
          synced_at: new Date().toISOString(),
          source_url: meta.source_url
        },
        plateAppearances: [],
        pitches: [],
        boxScoreStats
      };
    } else if (result && result.game) {
      result.game.game_type = result.game.game_type || meta.game_type;
      result.game.is_scrimmage = Boolean(result.game.is_scrimmage || meta.is_scrimmage);
      result.boxScoreStats = boxScoreStats;
      if (!result.game.total_pitches) {
        result.game.total_pitches = result.pitches.length || sumBoxScorePitchingPitches(boxScoreStats);
      }
    }

    if (result && window.GCParser && typeof window.GCParser.stampTeamAndSeason === 'function') {
      const finalTeam = (result.game && result.game.team_name) || meta.team_name || '';
      const finalSeason = (result.game && result.game.season_year) || meta.season_year || '';
      window.GCParser.stampTeamAndSeason(result, finalTeam, finalSeason);
    }

    return {
      ok: Boolean(result && result.game),
      meta,
      payloadCount: capturedPayloads.length,
      capturedEndpoints: capturedPayloads.map((p) => p.url),
      data: result
    };
  }

  async function captureFullGameAutomated() {
    await waitForGameContent(9000);
    await clickGameSubTab('plays');
    let playsResult = captureCurrentGame();

    // If Plays tab had 0 or incomplete pitches (e.g. collapsed pitch cards), expand them and re-capture
    if (!playsResult.ok || !playsResult.data || hasIncompletePitches(playsResult.data)) {
      await expandCollapsedPitchRows();
      const expandedResult = captureCurrentGame();
      if (expandedResult.ok && expandedResult.data &&
          ((expandedResult.data.pitches || []).length > ((playsResult.data && playsResult.data.pitches) || []).length)) {
        playsResult = expandedResult;
      }
    }

    const clickedBox = await clickGameSubTab('boxscore');
    const meta = (playsResult.data && playsResult.data.game) || extractPageMetadata();
    const capturedPitches = (playsResult.data && playsResult.data.pitches) || [];
    let boxStats = (playsResult.data && playsResult.data.boxScoreStats) || [];
    if (clickedBox || !boxStats.length) {
      const freshBox = captureBoxScoreStats(meta, capturedPitches);
      if (freshBox.length >= boxStats.length) boxStats = freshBox;
    } else if (window.GCParser && boxStats.length && capturedPitches.length) {
      boxStats = window.GCParser.enrichBoxScoreWithPitches(boxStats, capturedPitches, {});
    }

    if (playsResult.ok && playsResult.data) {
      playsResult.data.boxScoreStats = boxStats;
      if (!playsResult.data.game.total_pitches) {
        playsResult.data.game.total_pitches = capturedPitches.length || sumBoxScorePitchingPitches(boxStats);
      }
      return playsResult;
    }

    if (boxStats.length > 0) {
      return captureCurrentGame();
    }

    return playsResult;
  }

  // Listen for commands from popup.js / background.js
  extApi.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || !message.type) return;

    const handleAsync = async () => {
      if (message.type === 'GC_GET_PAGE_STATUS') {
        const onSchedule = isOnScheduleListPage();
        const scheduleGames = onSchedule ? discoverScheduleGames() : [];
        const meta = extractPageMetadata();
        const mainText = ((document.querySelector('main') || document.body)?.textContent || '').slice(0, 6000);
        const hasDomPlays = /\b(top|bottom)\s+\d+(?:st|nd|rd|th)?\b/i.test(mainText);
        return {
          ok: true,
          url: window.location.href,
          isSchedulePage: onSchedule,
          scheduleGames,
          meta,
          payloadCount: capturedPayloads.length,
          endpoints: capturedPayloads.map((p) => p.url),
          hasDomPlays
        };
      }

      if (message.type === 'GC_DISCOVER_SCHEDULE') {
        const games = message.fullScroll
          ? await discoverFullScheduleWithScroll()
          : discoverScheduleGames();
        return {
          ok: true,
          url: window.location.href,
          games
        };
      }

      if (message.type === 'GC_CAPTURE_GAME') {
        return captureCurrentGame(message.mode);
      }

      if (message.type === 'GC_CAPTURE_GAME_AUTOMATED') {
        return captureFullGameAutomated();
      }

      if (message.type === 'GC_GET_RAW_PAYLOADS') {
        return {
          ok: true,
          url: window.location.href,
          capturedAt: new Date().toISOString(),
          payloads: capturedPayloads
        };
      }

      return null;
    };

    if (typeof browser !== 'undefined') {
      return handleAsync();
    }
    handleAsync().then(sendResponse);
    return true;
  });

  // Lightweight floating capture pill on GameChanger Schedule & Game pages
  let badgeEl = null;
  let lastBadgeLabel = '';
  let lastBadgeVisible = false;

  function sendBgMessage(msg) {
    if (typeof browser !== 'undefined') {
      return browser.runtime.sendMessage(msg);
    }
    return new Promise((resolve) => chrome.runtime.sendMessage(msg, resolve));
  }

  function ensureFloatingBadge() {
    if (badgeEl || !document.body) return;
    badgeEl = document.createElement('div');
    badgeEl.id = 'gc-pitch-sync-hud';
    badgeEl.style.cssText = [
      'position:fixed',
      'bottom:18px',
      'right:18px',
      'z-index:2147483640',
      'display:flex',
      'align-items:center',
      'gap:8px',
      'padding:8px 13px',
      'border-radius:999px',
      'background:#12372A',
      'color:#FAF8F5',
      'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif',
      'font-size:12px',
      'font-weight:600',
      'box-shadow:0 6px 20px rgba(0,0,0,0.22)',
      'border:1px solid rgba(255,255,255,0.16)',
      'cursor:pointer',
      'transition:transform 0.15s ease'
    ].join(';');

    badgeEl.innerHTML = '<span style="font-size:14px;">&#9918;</span><span id="gc-sync-hud-label">Capture Plays</span>';

    badgeEl.addEventListener('mouseenter', () => {
      badgeEl.style.transform = 'translateY(-1px)';
    });
    badgeEl.addEventListener('mouseleave', () => {
      badgeEl.style.transform = 'translateY(0)';
    });

    badgeEl.addEventListener('click', async () => {
      const label = document.getElementById('gc-sync-hud-label');

      if (isOnScheduleListPage()) {
        if (label) label.textContent = 'Scanning Full Schedule...';
        const games = await discoverFullScheduleWithScroll();
        if (!games.length) {
          if (label) label.textContent = 'No Games Found on Schedule';
          setTimeout(() => { lastBadgeLabel = ''; updateFloatingBadge(); }, 2600);
          return;
        }
        if (label) label.textContent = `Starting Batch (${games.length} games)...`;
        try {
          const resp = await sendBgMessage({
            type: 'GC_START_BATCH_CAPTURE',
            games,
            skipCaptured: true,
            onlyCompleted: false,
            gameTypeFilter: 'all'
          });
          if (label) {
            label.textContent = resp && resp.ok
              ? `Batch Running (${resp.queued} games) — Open Popup`
              : (resp && resp.error) || 'Batch Failed';
          }
        } catch (_) {
          if (label) label.textContent = 'Batch Error';
        }
        setTimeout(() => { lastBadgeLabel = ''; updateFloatingBadge(); }, 4000);
        return;
      }

      if (label) label.textContent = 'Capturing Plays & Stats...';
      const res = await captureFullGameAutomated();
      if (!res.ok) {
        if (label) label.textContent = 'Open Plays or Box Score Tab';
        setTimeout(() => { lastBadgeLabel = ''; updateFloatingBadge(); }, 2600);
        return;
      }

      try {
        const resp = await sendBgMessage({
          type: 'GC_SAVE_AND_SYNC_GAME',
          payload: res.data,
          capturedEndpoints: res.capturedEndpoints || [],
          autoSync: true
        });
        const pitchN = (res.data.pitches || []).length;
        const boxN = (res.data.boxScoreStats || []).length;
        if (!resp || !resp.ok) {
          if (label) label.textContent = 'Saved Locally';
        } else if (resp.synced) {
          if (label) label.textContent = `Synced (${pitchN}P / ${boxN} Box)`;
        } else {
          if (label) label.textContent = `Saved (${pitchN}P / ${boxN} Box)`;
        }
      } catch (_) {
        if (label) label.textContent = 'Saved Locally';
      }
      setTimeout(() => { lastBadgeLabel = ''; updateFloatingBadge(); }, 3200);
    });

    document.body.appendChild(badgeEl);
  }

  // Zero-DOM-scan floating badge updater (never runs querySelectorAll in the background)
  function updateFloatingBadge() {
    const onSchedule = isOnScheduleListPage();
    const onGamePage = /\/(games|schedule|event|plays)\b/i.test(window.location.pathname);
    const shouldShow = onSchedule || onGamePage || capturedPayloads.length > 0;

    if (!shouldShow) {
      if (badgeEl && lastBadgeVisible) {
        badgeEl.style.display = 'none';
        lastBadgeVisible = false;
      }
      return;
    }

    ensureFloatingBadge();
    if (!badgeEl) return;

    if (!lastBadgeVisible) {
      badgeEl.style.display = 'flex';
      lastBadgeVisible = true;
    }

    const nextLabel = onSchedule
      ? 'Batch Capture Schedule'
      : capturedPayloads.length > 0
        ? `Capture Plays & Stats (${capturedPayloads.length} API)`
        : 'Capture Plays & Stats';

    if (nextLabel !== lastBadgeLabel) {
      const label = document.getElementById('gc-sync-hud-label');
      if (label) label.textContent = nextLabel;
      lastBadgeLabel = nextLabel;
    }
  }

  // Lightweight SPA URL watcher (no MutationObserver on document.body!)
  function checkUrlChange() {
    if (window.location.href !== lastUrl) {
      resetIfGameChanged();
      updateFloatingBadge();
    }
  }

  window.addEventListener('popstate', checkUrlChange);
  setInterval(checkUrlChange, 1500);
  updateFloatingBadge();
})();
