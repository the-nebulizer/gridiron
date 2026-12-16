#!/usr/bin/env node
// Backtest of every model in use, run on the SHIPPED code (scripts/forecast-core.mjs,
// scripts/forecast-data.mjs, scripts/value-core.mjs), walk-forward: for each week W the
// model is fitted on games before W only. Run from the repo root:
//   node research/2026-12-16-active-models/run.mjs
// Data: data/model/ (the forecast's own cache) plus every week's real rosters and
// matchups for this league and last season's, cached under data/model/matchups/.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as sleeper from '../../scripts/sleeper.mjs';
import { loadModelRows } from '../../scripts/forecast-data.mjs';
import { buildModel, forecastPlayer, bestLineupToWin, winProbability, lineupStats, Phi, WIN_SPREAD_FACTOR } from '../../scripts/forecast-core.mjs';
import { bestLineup } from '../../scripts/value-core.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const snapshot = JSON.parse(await readFile(path.join(root, 'data/league/snapshot.json'), 'utf8'));
const config = JSON.parse(await readFile(path.join(root, 'config.json'), 'utf8'));
const league = await sleeper.getLeague(config.league_id);
const prev = await sleeper.getLeague(league.previous_league_id);
const S0 = Number(prev.season), S1 = Number(snapshot.season);
const lastDone = snapshot.week - 1; // last finished week this season

const rows = await loadModelRows({ root, season: S1, week: snapshot.week, scoring: snapshot.league.scoring, prevSeason: S0, prevScoring: prev.scoring_settings, forecastWeeks: [snapshot.week] });
const POS = ['QB', 'RB', 'WR', 'TE', 'K', 'DEF'];
const MIN = { QB: 10, RB: 5, WR: 5, TE: 4, K: 5, DEF: 4 };
const slotsOf = { [S0]: prev.roster_positions.filter((s) => !['BN', 'IR', 'TAXI'].includes(s)), [S1]: snapshot.league.roster_positions.filter((s) => !['BN', 'IR', 'TAXI'].includes(s)) };

async function matchups(season, leagueId, w) {
  const f = path.join(root, 'data/model/matchups', String(season), `m${w}.json`);
  try { return JSON.parse(await readFile(f, 'utf8')); } catch {}
  const m = await sleeper.getMatchups(leagueId, w);
  await mkdir(path.dirname(f), { recursive: true }); await writeFile(f, JSON.stringify(m));
  return m;
}

// Weeks evaluated: from Week 5 (enough history) through each season's regular season.
const evalWeeks = [];
for (let w = 5; w <= 17; w++) evalWeeks.push([S0, w]);
for (let w = 5; w <= lastDone; w++) evalWeeks.push([S1, w]);
const gameWeeks = evalWeeks.filter(([s, w]) => w < (s === S0 ? prev.settings.playoff_week_start : snapshot.league.playoff_week_start));

const r2 = (x) => Math.round(x * 100) / 100;
const mean = (a) => a.reduce((s, x) => s + x, 0) / (a.length || 1);
const se = (a) => { const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, a.length - 1) / a.length); };

const P = {}; // player-level accumulators per position and method
const pairAcc = {}; const cover = { 50: [0, 0], 80: [0, 0] };
const games = []; const cal = []; const fa = { forecast: [], sleeper: [], blend: [], agree: [] }; const block = [];

for (const [season, W] of evalWeeks) {
  for (const r of rows) delete r.xfp;
  const model = buildModel(rows, season, W);
  const wk = rows.filter((r) => r.season === season && r.w === W);
  const at = new Map(wk.map((r) => [r.id, r]));

  // A. player level
  const played = wk.filter((r) => r.played && POS.includes(r.pos) && r.proj >= MIN[r.pos]);
  for (const r of played) {
    const mu = model.expected(r), sd = model.sdOf(r.pos, mu);
    for (const [k, v] of [['forecast', mu], ['sleeper', r.proj], ['blend', (mu + r.proj) / 2]]) { const a = ((P[r.pos] ??= {})[k] ??= []); a.push(Math.abs(v - r.act)); }
    cover[50][1]++; cover[80][1]++; if (Math.abs(r.act - mu) <= 0.674 * sd) cover[50][0]++; if (Math.abs(r.act - mu) <= 1.2816 * sd) cover[80][0]++;
    r._mu = mu;
  }
  const byPos = {}; for (const r of played) (byPos[r.pos] ??= []).push(r);
  for (const [pos, L] of Object.entries(byPos)) for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length; j++) {
    const a = L[i], b = L[j]; if (a.act === b.act || Math.abs(a.proj - b.proj) > 3) continue;
    for (const [k, f] of [['forecast', (r) => r._mu], ['sleeper', (r) => r.proj], ['blend', (r) => (r._mu + r.proj) / 2]]) { if (f(a) === f(b)) continue; const acc = ((pairAcc[pos] ??= {})[k] ??= [0, 0]); acc[1]++; if ((f(a) > f(b)) === (a.act > b.act)) acc[0]++; }
  }

  // B–F need this league's real rosters that week
  if (!gameWeeks.some(([s, w]) => s === season && w === W)) continue;
  const ms = await matchups(season, season === S0 ? league.previous_league_id : config.league_id, W);
  const slots = slotsOf[season];
  const toPlayers = (m) => m.players.filter((id) => !(m.reserve ?? []).includes(id)).map((id) => {
    const r = at.get(id);
    const fp = r && POS.includes(r.pos) ? forecastPlayer(model, r) : { id, name: id, position: r?.pos ?? 'X', mu: 0, sd: 0.01, proj: 0 };
    return { ...fp, act: m.players_points?.[id] ?? 0 };
  }).filter((p) => POS.includes(p.position));
  const team = new Map(ms.map((m) => [m.roster_id, toPlayers(m)]));
  const rostered = new Set(ms.flatMap((m) => m.players));
  const pick = (ps, f) => bestLineup(slots, ps, f).lineup.map((l) => l.player).filter(Boolean);
  const pts = (L) => L.reduce((s, p) => s + p.act, 0);
  // the free-agent pool that week: projected players on nobody's roster
  const pool = wk.filter((r) => !rostered.has(r.id) && POS.includes(r.pos) && r.proj > 0).map((r) => ({ ...forecastPlayer(model, r), act: r.played ? r.act : 0 }));
  const topFA = (f) => [...pool].sort((a, b) => f(b) - f(a)).slice(0, 12);

  for (const m of ms) {
    const opp = ms.find((x) => x.matchup_id === m.matchup_id && x.roster_id !== m.roster_id); if (!opp || m.matchup_id == null) continue;
    const mine = team.get(m.roster_id), theirs = team.get(opp.roster_id);
    const win = bestLineupToWin(model, slots, mine, theirs);
    const Lwin = win.lineup.map((l) => l.player).filter(Boolean);
    const Lmean = pick(mine, (p) => p.mu), Lslp = pick(mine, (p) => p.proj), Lbest = pick(mine, (p) => p.act), Lbl = pick(mine, (p) => (p.mu + p.proj) / 2);
    games.push({ season, W, forecast: pts(Lwin), mean: pts(Lmean), sleeper: pts(Lslp), blend: pts(Lbl), manager: m.points, hindsight: pts(Lbest), opp: opp.points });
    const oppL = pick(theirs, (p) => p.mu);
    cal.push({ d: lineupStats(model, Lwin).mu - lineupStats(model, oppL).mu, sd: Math.sqrt(lineupStats(model, Lwin).v + lineupStats(model, oppL).v), y: pts(Lwin) > opp.points ? 1 : 0 });

    // E. best free-agent add for this week, each method choosing with its own numbers
    const gainBy = (f, next) => { const L = pick(next, f); return { e: L.reduce((s, p) => s + f(p), 0) - pick(mine, f).reduce((s, p) => s + f(p), 0), L }; };
    for (const [method, f] of [['forecast', (p) => p.mu], ['sleeper', (p) => p.proj], ['blend', (p) => (p.mu + p.proj) / 2]]) {
      const base = pick(mine, f); const baseE = base.reduce((s, p) => s + f(p), 0);
      let best = null;
      for (const c of topFA(f)) for (const d of mine) {
        const next = mine.filter((p) => p.id !== d.id).concat([c]);
        const L = pick(next, f); const e = L.reduce((s, p) => s + f(p), 0) - baseE;
        if (!best || e > best.e) best = { e, L, next };
      }
      if (best && best.e >= 0.5) fa[method].push({ predicted: best.e, realized: pts(best.L) - pts(base) });
      // 'agree': the forecast's pick, made only when Sleeper's projection also says it gains
      if (method === 'forecast' && best && best.e >= 0.5) { const g = gainBy((p) => p.proj, best.next); if (g.e > 0) fa.agree.push({ predicted: best.e, realized: pts(best.L) - pts(base) }); }
    }
    // F. blocking: the free agent that would help this week's opponent most, predicted vs realized
    const oBase = pick(theirs, (p) => p.mu); const oE = oBase.reduce((s, p) => s + p.mu, 0);
    let bb = null;
    for (const c of topFA((p) => p.mu)) for (const d of theirs) {
      const L = pick(theirs.filter((p) => p.id !== d.id).concat([c]), (p) => p.mu); const e = L.reduce((s, p) => s + p.mu, 0) - oE;
      if (!bb || e > bb.e) bb = { e, L };
    }
    if (bb && bb.e >= 0.5) block.push({ predicted: bb.e, realized: pts(bb.L) - pts(oBase) });
  }
}

// ---- report ----
const out = [];
const say = (s = '') => { out.push(s); console.log(s); };
say(`Backtest of the models in use — shipped code, walk-forward. ${S0} weeks 5–17 and ${S1} weeks 5–${lastDone} for players; real games in this league, weeks 5–14 of ${S0} and 5–${lastDone} of ${S1}.\n`);
say('A. EXPECTED POINTS — forecast vs Sleeper projection');
say('   position   n     MAE forecast / Sleeper / blend     close calls right: forecast / Sleeper / blend (pairs)');
for (const pos of POS) {
  const p = P[pos]; if (!p) continue; const a = pairAcc[pos] ?? {};
  const pc = (k) => (a[k] ? `${(100 * a[k][0] / a[k][1]).toFixed(1)}%` : '—');
  say(`   ${pos.padEnd(9)} ${String(p.forecast.length).padStart(4)}   ${mean(p.forecast).toFixed(2)} / ${mean(p.sleeper).toFixed(2)} / ${mean(p.blend).toFixed(2)}         ${pc('forecast')} / ${pc('sleeper')} / ${pc('blend')} (${a.forecast?.[1] ?? 0})`);
}
say(`\nB. RANGES — share of actual scores inside the forecast's range: middle half ${(100 * cover[50][0] / cover[50][1]).toFixed(0)}% (target 50), middle 80% ${(100 * cover[80][0] / cover[80][1]).toFixed(0)}% (target 80)`);

say(`\nC. LINEUPS — ${games.length} real team-games; what each way of setting the lineup actually scored`);
for (const k of ['forecast', 'mean', 'sleeper', 'blend', 'manager', 'hindsight']) {
  const label = { forecast: 'forecast (lineup to win, shipped)', mean: 'forecast, most expected points', sleeper: 'Sleeper projection', blend: 'blend of forecast and Sleeper', manager: 'what the manager started', hindsight: 'perfect hindsight' }[k];
  const v = games.map((g) => g[k]); const wins = games.filter((g) => g[k] > g.opp).length;
  say(`   ${label.padEnd(36)} ${mean(v).toFixed(2)} pts/game   won ${wins}/${games.length} (${(100 * wins / games.length).toFixed(1)}%)`);
}
const diff = (a, b) => games.map((g) => g[a] - g[b]);
say(`   forecast minus Sleeper projection: ${mean(diff('forecast', 'sleeper')).toFixed(2)} pts/game (se ${se(diff('forecast', 'sleeper')).toFixed(2)})`);
say(`   blend minus Sleeper projection:    ${mean(diff('blend', 'sleeper')).toFixed(2)} pts/game (se ${se(diff('blend', 'sleeper')).toFixed(2)})`);
say(`   forecast minus manager:            ${mean(diff('forecast', 'manager')).toFixed(2)} pts/game (se ${se(diff('forecast', 'manager')).toFixed(2)})`);

say('\nD. WIN PROBABILITY — calibration of the shipped number');
for (const k of [1, WIN_SPREAD_FACTOR, 2]) {
  let brier = 0, ll = 0; for (const c of cal) { const p = Math.min(0.99, Math.max(0.01, Phi(c.d / (c.sd * k)))); brier += (p - c.y) ** 2; ll += c.y ? Math.log(p) : Math.log(1 - p); }
  say(`   spread x${k}${k === WIN_SPREAD_FACTOR ? ' (shipped)' : ''}: Brier ${(brier / cal.length).toFixed(4)}  log-loss ${(-ll / cal.length).toFixed(4)}   (a coin flip scores 0.2500 / 0.6931)`);
}
const buckets = {}; for (const c of cal) { const p = Phi(c.d / (c.sd * WIN_SPREAD_FACTOR)); const b = Math.min(4, Math.floor(p * 5)); (buckets[b] ??= []).push([p, c.y]); }
for (const [b, L] of Object.entries(buckets).sort()) say(`   said ${b * 20}–${b * 20 + 20}%: ${L.length} games, average said ${(100 * mean(L.map((x) => x[0]))).toFixed(0)}%, won ${(100 * mean(L.map((x) => x[1]))).toFixed(0)}%`);

say('\nE. FREE-AGENT PICKUPS — the best add each team could have made each week (any free agent, best drop), this week\'s points');
for (const k of ['forecast', 'sleeper', 'blend', 'agree']) {
  const v = fa[k]; if (!v.length) continue;
  say(`   chosen by ${k.padEnd(9)} ${v.length} adds: predicted +${mean(v.map((x) => x.predicted)).toFixed(2)}, actually +${mean(v.map((x) => x.realized)).toFixed(2)} (se ${se(v.map((x) => x.realized)).toFixed(2)}), helped in ${(100 * mean(v.map((x) => (x.realized > 0 ? 1 : 0)))).toFixed(0)}%, hurt in ${(100 * mean(v.map((x) => (x.realized < 0 ? 1 : 0)))).toFixed(0)}%`);
  for (const t of [1, 3, 5]) { const s = v.filter((x) => x.predicted >= t); if (s.length > 5) say(`      when predicted ≥ ${t}: ${s.length} adds, actually +${mean(s.map((x) => x.realized)).toFixed(2)} (se ${se(s.map((x) => x.realized)).toFixed(2)})`); }
}

say('\nF. BLOCKING — the free agent that would most help this week\'s opponent, predicted vs actual gain to them');
if (block.length) {
  say(`   ${block.length} cases: predicted +${mean(block.map((x) => x.predicted)).toFixed(2)}, actually +${mean(block.map((x) => x.realized)).toFixed(2)} (se ${se(block.map((x) => x.realized)).toFixed(2)})`);
  for (const t of [2, 4]) { const s = block.filter((x) => x.predicted >= t); if (s.length > 5) say(`      when predicted ≥ ${t}: ${s.length} cases, actually +${mean(s.map((x) => x.realized)).toFixed(2)} (se ${se(s.map((x) => x.realized)).toFixed(2)})`); }
}
say('\nG. TRADES — not backtestable: three completed trades this season is too few to measure anything. The trade check uses the same week-by-week numbers tested in A–C.');
await writeFile(path.join(path.dirname(fileURLToPath(import.meta.url)), 'results.txt'), out.join('\n') + '\n');
