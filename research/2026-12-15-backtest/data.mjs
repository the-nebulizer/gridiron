// rows_<season>.json: every player-week with a projection or a stat line, league scoring,
// Vegas context, usage. played=false rows (inactive/bye) carry act 0.
import fs from 'node:fs';
import { scoreLine } from '../../scripts/value-core.mjs';
const S = (process.env.BT_DIR ?? 'data/backtest');
function csv(text) { const out = []; for (const line of text.split('\n')) { if (!line) continue; const f = []; let cur = '', q = false; for (const ch of line) { if (ch === '"') q = !q; else if (ch === ',' && !q) { f.push(cur); cur = ''; } else cur += ch; } f.push(cur); out.push(f); } return out; }
const g = csv(fs.readFileSync(`${S}/nflverse/games.csv`, 'utf8')); const ix = Object.fromEntries(g[0].map((h, i) => [h, i]));
const T = (t) => (t === 'LA' ? 'LAR' : t);
for (const [season, dir, scoring, lastW] of [
  [2025, `${S}/bt25`, JSON.parse(fs.readFileSync(`${S}/bt25/league.json`)).scoring_settings, 17],
  [2026, `${S}/bt/data`, JSON.parse(fs.readFileSync('../../data/league/snapshot.json', 'utf8')).league.scoring, 15],
]) {
  const game = {};
  for (const r of g.slice(1)) {
    if (r[ix.season] !== String(season) || r[ix.game_type] !== 'REG') continue;
    const w = +r[ix.week], home = T(r[ix.home_team]), away = T(r[ix.away_team]);
    const spread = +r[ix.spread_line], total = +r[ix.total_line]; const roof = r[ix.roof];
    const ctx = (isHome) => ({ itt: total / 2 + (isHome ? spread : -spread) / 2, spread: isHome ? spread : -spread, total, home: isHome ? 1 : 0, indoor: roof === 'dome' || roof === 'closed' ? 1 : 0, rest: +r[ix[isHome ? 'home_rest' : 'away_rest']], gid: r[ix.game_id] });
    game[`${w}:${home}`] = ctx(true); game[`${w}:${away}`] = ctx(false);
  }
  const rows = [];
  for (let w = 1; w <= lastW; w++) {
    const pj = new Map();
    for (const r of JSON.parse(fs.readFileSync(`${dir}/projections${w}.json`))) if (r.stats) pj.set(r.id, r);
    const seen = new Set();
    const st = fs.existsSync(`${dir}/stats${w}.json`) && !(season === 2026 && w === 15) ? JSON.parse(fs.readFileSync(`${dir}/stats${w}.json`)) : [];
    for (const r of st) {
      const s = r.stats; if (!s || !(s.gp > 0) || !r.team || !r.opp) continue; seen.add(r.id);
      const p = pj.get(r.id);
      rows.push({ season, w, id: r.id, name: r.name, pos: r.pos, team: r.team, opp: r.opp, played: true, act: scoreLine(s, scoring),
        proj: p && p.stats.gp > 0 ? scoreLine(p.stats, scoring) : 0,
        snap: s.tm_off_snp > 0 ? (s.off_snp ?? 0) / s.tm_off_snp : null,
        att: s.rush_att ?? 0, tgt: s.rec_tgt ?? 0, rz: (s.rec_rz_tgt ?? 0) + (s.rush_rz_att ?? 0), patt: s.pass_att ?? 0, ...(game[`${w}:${r.team}`] ?? {}) });
    }
    for (const [id, p] of pj) {
      if (seen.has(id) || !p.team || !p.opp || !['QB', 'RB', 'WR', 'TE', 'K', 'DEF'].includes(p.pos)) continue;
      const pr = p.stats.gp > 0 ? scoreLine(p.stats, scoring) : 0;
      if (pr <= 0 && w !== lastW) continue;
      rows.push({ season, w, id, name: p.name, pos: p.pos, team: p.team, opp: p.opp, played: season === 2026 && w === 15 ? null : false, act: season === 2026 && w === 15 ? null : 0, proj: pr, ...(game[`${w}:${p.team}`] ?? {}) });
    }
  }
  fs.writeFileSync(`${S}/m2/rows_${season}.json`, JSON.stringify(rows));
  console.log(season, 'rows', rows.length, 'played', rows.filter(r => r.played).length, 'no line', rows.filter(r => r.itt == null).length);
}
