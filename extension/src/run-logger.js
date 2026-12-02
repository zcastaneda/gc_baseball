/**
 * Per-Run Diagnostic Logger for GameChanger Pitch & Play Sync
 *
 * Builds clean, human-readable .log files for each single-game capture,
 * schedule batch capture, or sync-all run. Strips URL query strings so
 * signed parameters or tokens are never written to log files.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.GCRunLogger = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function formatLocalTimestamp(dateObj) {
    const d = dateObj instanceof Date ? dateObj : new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  }

  function formatFileStamp(dateObj) {
    const d = dateObj instanceof Date ? dateObj : new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}_${pad2(d.getHours())}-${pad2(d.getMinutes())}-${pad2(d.getSeconds())}`;
  }

  function sanitizeUrlForLog(rawUrl) {
    const s = String(rawUrl || '').trim();
    if (!s) return '';
    try {
      const u = new URL(s);
      return `${u.origin}${u.pathname}`;
    } catch (_) {
      return s.split('?')[0].split('#')[0];
    }
  }

  function buildLogFilename(runType, dateObj) {
    const safeType = String(runType || 'run').toLowerCase().replace(/[^a-z0-9-]+/g, '-');
    return `gc-pitch-sync-logs/gc-sync-${safeType}-${formatFileStamp(dateObj)}.log`;
  }

  function createRunLog(runType, meta) {
    const startedAt = new Date();
    const info = meta || {};
    const entries = [];

    function log(level, message) {
      const ts = formatLocalTimestamp(new Date());
      entries.push(`[${ts}] [${String(level || 'INFO').toUpperCase()}] ${String(message || '')}`);
    }

    function logGameResult(details) {
      const d = details || {};
      const g = d.game || {};
      const paCount = Number(d.paCount ?? 0);
      const pitchCount = Number(d.pitchCount ?? 0);
      const boxCount = Number(d.boxCount ?? 0);
      const matchup = `${g.away_team || 'Away'} vs ${g.home_team || 'Home'}`;
      const gameType = g.is_scrimmage || g.game_type === 'scrimmage' ? 'scrimmage' : 'regular';

      log(
        'INFO',
        `Game ${g.game_id || '(unknown)'} | team=${g.team_name || '?'} | season=${g.season_year || '?'} | ${matchup} | date=${g.game_date || '?'} | type=${gameType} | source=${g.source || '?'} | PA=${paCount} | Pitches=${pitchCount} | BoxRows=${boxCount}`
      );

      if (paCount > 0 && pitchCount === 0) {
        log('WARN', `  0 pitches extracted for ${paCount} plate appearances (check intercepted endpoints below).`);
      } else if (paCount > 0 && pitchCount < paCount) {
        log('WARN', `  Incomplete pitches: ${pitchCount} pitches for ${paCount} plate appearances.`);
      }

      const endpoints = Array.isArray(d.endpoints) ? d.endpoints : [];
      if (endpoints.length > 0) {
        const cleanUrls = Array.from(new Set(endpoints.map(sanitizeUrlForLog).filter(Boolean)));
        log('INFO', `  Intercepted GC API endpoints (${cleanUrls.length}):`);
        for (const u of cleanUrls.slice(0, 25)) {
          log('INFO', `    - ${u}`);
        }
        if (cleanUrls.length > 25) {
          log('INFO', `    ... (${cleanUrls.length - 25} more)`);
        }
      }

      const samplePitches = Array.isArray(d.samplePitches) ? d.samplePitches.slice(0, 3) : [];
      if (samplePitches.length > 0) {
        log('INFO', '  Sample pitches:');
        for (const p of samplePitches) {
          log(
            'INFO',
            `    - #${p.pitch_in_game || '?'} (PA pitch ${p.pitch_in_pa || '?'}) ${p.count_before || '?'} ${p.pitch_result || '?'} | batter=${p.batter || '?'} | pitcher=${p.pitcher || '?'} | "${p.description || ''}"`
          );
        }
      }

      if (d.syncStatus) {
        log(d.syncError ? 'ERROR' : 'INFO', `  Sync: ${d.syncStatus}${d.syncError ? ` (${d.syncError})` : ''}`);
      }
    }

    function finalize(summary) {
      const finishedAt = new Date();
      const durationSec = ((finishedAt.getTime() - startedAt.getTime()) / 1000).toFixed(2);
      const sum = summary || {};
      const headerLines = [
        '========================================================================',
        `GameChanger Pitch & Play Sync — Run Log`,
        `Version     : ${info.version ? `v${info.version}` : 'unknown'}`,
        `Run Type    : ${runType || 'run'}`,
        `Started At  : ${formatLocalTimestamp(startedAt)}`,
        `Finished At : ${formatLocalTimestamp(finishedAt)} (${durationSec}s)`,
        `Sheet       : ${info.spreadsheetTitle || '(not linked)'}${info.spreadsheetId ? ` [${info.spreadsheetId}]` : ''}`,
        '========================================================================',
        ''
      ];

      const footerLines = ['', '------------------------------------------------------------------------'];
      for (const [k, v] of Object.entries(sum)) {
        footerLines.push(`${k}: ${v}`);
      }
      footerLines.push('------------------------------------------------------------------------', '');

      const filename = buildLogFilename(runType, startedAt);
      const content = `${headerLines.join('\n')}${entries.join('\n')}${footerLines.join('\n')}`;
      return {
        id: `run-${startedAt.getTime()}`,
        runType: runType || 'run',
        startedAt: startedAt.toISOString(),
        finishedAt: finishedAt.toISOString(),
        filename,
        content
      };
    }

    return {
      log,
      logGameResult,
      finalize
    };
  }

  return {
    formatLocalTimestamp,
    formatFileStamp,
    sanitizeUrlForLog,
    buildLogFilename,
    createRunLog
  };
});
