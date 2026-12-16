// Data for the forecast model (scripts/forecast-core.mjs): every player-week of
// this season and last, scored in each season's own league settings, with the
// betting line for his game. Cached under data/model/ (gitignored).
//
// Sources, all reachable from the cloud routines:
//   api.sleeper.app/stats|projections/nfl/<season>/<week>  — box scores and Sleeper's
//     weekly projections, with each player's team and opponent that week
//   api.sleeper.app/v1/league/<previous_league_id>          — last season's scoring
//   raw.githubusercontent.com/nflverse/nfldata/.../games.csv — spread, total, roof, rest
//
// A finished week never changes, so it is fetched once. The week being forecast
// and the newest finished week are refetched when older than 6 hours.
import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { scoreLine } from './value-core.mjs';

const POS = ['QB', 'RB', 'WR', 'TE', 'K', 'DEF'];
const posQuery = POS.map((p) => `position[]=${p}`).join('&');
const GAMES_URL = 'https://raw.githubusercontent.com/nflverse/nfldata/master/data/games.csv';
const FRESH_MS = 6 * 3600 * 1000;

async function cached(file, url, maxAgeMs, parse = (t) => JSON.parse(t)) {
  try {
    const s = await stat(file);
    if (maxAgeMs == null || Date.now() - s.mtimeMs < maxAgeMs) return parse(await readFile(file, 'utf8'));
  } catch {}
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  const text = await res.text();
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
  return parse(text);
}

export function parseCsv(text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    const f = []; let cur = '', q = false;
    for (const ch of line) { if (ch === '"') q = !q; else if (ch === ',' && !q) { f.push(cur); cur = ''; } else cur += ch; }
    f.push(cur); out.push(f);
  }
  return out;
}

const T = (t) => (t === 'LA' ? 'LAR' : t); // nflverse spells the Rams LA

export function gameContext(csvRows, season) {
  const ix = Object.fromEntries(csvRows[0].map((h, i) => [h, i]));
  const game = {};
  for (const r of csvRows.slice(1)) {
    if (r[ix.season] !== String(season) || r[ix.game_type] !== 'REG') continue;
    const w = +r[ix.week], home = T(r[ix.home_team]), away = T(r[ix.away_team]);
    const num = (x) => (x === '' || x == null ? NaN : Number(x));
    const spread = num(r[ix.spread_line]), total = num(r[ix.total_line]);
    if (!Number.isFinite(spread) || !Number.isFinite(total)) continue;
    const roof = r[ix.roof];
    const ctx = (isHome) => ({
      itt: total / 2 + (isHome ? spread : -spread) / 2, spread: isHome ? spread : -spread, total,
      home: isHome ? 1 : 0, indoor: roof === 'dome' || roof === 'closed' ? 1 : 0,
      rest: +r[ix[isHome ? 'home_rest' : 'away_rest']], gid: r[ix.game_id],
    });
    game[`${w}:${home}`] = ctx(true); game[`${w}:${away}`] = ctx(false);
  }
  return game;
}

// rows: { season, w, id, name, pos, team, opp, played, act, proj, snap, att, tgt, rz, patt, itt, spread, gid, ... }
// For the forecast week `played` and `act` are null.
// `forecastWeeks`: the weeks to forecast (default just `week`); finished weeks before `week` are history.
export async function loadModelRows({ root, season, week, scoring, prevSeason, prevScoring, forecastWeeks = [week] }) {
  const dir = path.join(root, 'data', 'model');
  const games = await cached(path.join(dir, 'games.csv'), GAMES_URL, FRESH_MS, parseCsv);
  const rows = [];
  const plan = [];
  if (prevSeason && prevScoring) plan.push({ s: prevSeason, scoring: prevScoring, last: 18, forecast: new Set() });
  plan.push({ s: season, scoring, last: Math.max(week, ...forecastWeeks), forecast: new Set(forecastWeeks) });
  for (const { s, scoring: sc, last, forecast } of plan) {
    const game = gameContext(games, s);
    for (let w = 1; w <= last; w++) {
      const isForecast = forecast.has(w);
      if (!isForecast && w >= week && s === season) continue;
      const age = isForecast || (s === season && w >= week - 1) ? FRESH_MS : null;
      const proj = await cached(path.join(dir, String(s), `projections${w}.json`), `https://api.sleeper.app/projections/nfl/${s}/${w}?season_type=regular&${posQuery}`, age).catch(() => []);
      if (!proj.length && !isForecast) continue;
      const stats = isForecast ? [] : await cached(path.join(dir, String(s), `stats${w}.json`), `https://api.sleeper.app/stats/nfl/${s}/${w}?season_type=regular&${posQuery}`, age).catch(() => []);
      const pj = new Map(proj.filter((r) => r.stats).map((r) => [r.player_id, r]));
      const seen = new Set();
      for (const r of stats) {
        const st = r.stats;
        if (!st || !(st.gp > 0) || !r.team || !r.opponent) continue;
        seen.add(r.player_id);
        const p = pj.get(r.player_id);
        rows.push({
          season: s, w, id: r.player_id, name: nameOf(r), pos: r.player?.position, team: r.team, opp: r.opponent,
          played: true, act: scoreLine(st, sc), proj: p && p.stats.gp > 0 ? scoreLine(p.stats, sc) : 0,
          snap: st.tm_off_snp > 0 ? (st.off_snp ?? 0) / st.tm_off_snp : null,
          att: st.rush_att ?? 0, tgt: st.rec_tgt ?? 0, rz: (st.rec_rz_tgt ?? 0) + (st.rush_rz_att ?? 0), patt: st.pass_att ?? 0,
          ...(game[`${w}:${r.team}`] ?? {}),
        });
      }
      for (const [id, p] of pj) {
        if (seen.has(id) || !p.team || !p.opponent || !POS.includes(p.player?.position)) continue;
        const pr = p.stats.gp > 0 ? scoreLine(p.stats, sc) : 0;
        if (pr <= 0 && !isForecast) continue;
        rows.push({ season: s, w, id, name: nameOf(p), pos: p.player.position, team: p.team, opp: p.opponent,
          played: isForecast ? null : false, act: isForecast ? null : 0, proj: pr, ...(game[`${w}:${p.team}`] ?? {}) });
      }
    }
  }
  return rows;
}

function nameOf(r) {
  return r.player ? `${r.player.first_name} ${r.player.last_name}`.trim() : r.player_id;
}
