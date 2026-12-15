#!/usr/bin/env node
// This week's lineup decision: every player's expected points and likely range,
// the lineup with the best chance to beat this week's opponent, the win
// probability, and what each possible swap does to it. Model: forecast-core.mjs;
// why this model: docs/MODEL.md.
//
//   node scripts/forecast.mjs            # this week, vs this week's opponent
//   node scripts/forecast.mjs --week 16  # a later week (lines and projections permitting)
//   node scripts/forecast.mjs --free     # also the best free agent at each position
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as sleeper from './sleeper.mjs';
import { CURRENT_WEEK_OUT } from './value-core.mjs';
import { SLOT_ELIGIBILITY } from './outlook-core.mjs';
import { loadModelRows } from './forecast-data.mjs';
import { buildModel, forecastPlayer, bestLineupToWin, winProbability, lineupStats } from './forecast-core.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const snapshot = JSON.parse(await readFile(path.join(root, 'data', 'league', 'snapshot.json'), 'utf8'));
const config = JSON.parse(await readFile(path.join(root, 'config.json'), 'utf8'));
const arg = (k) => { const i = process.argv.indexOf(k); return i > -1 ? process.argv[i + 1] : null; };
const week = Number(arg('--week') ?? snapshot.week);
const season = Number(snapshot.season);

const league = await sleeper.getLeague(config.league_id);
const prev = league.previous_league_id ? await sleeper.getLeague(league.previous_league_id).catch(() => null) : null;
const rows = await loadModelRows({ root, season, week, scoring: snapshot.league.scoring, prevSeason: prev ? Number(prev.season) : null, prevScoring: prev?.scoring_settings ?? null });
const model = buildModel(rows, season, week);
const at = new Map(rows.filter((r) => r.season === season && r.w === week).map((r) => [r.id, r]));

const slots = snapshot.league.roster_positions.filter((s) => !['BN', 'IR', 'TAXI'].includes(s));
const asPlayer = (p) => {
  const fp = forecastPlayer(model, at.get(p.id), { id: p.id, name: p.name, position: p.position });
  if (week === snapshot.week && CURRENT_WEEK_OUT.test(p.injury_status ?? '')) { fp.mu = 0; fp.sd = 0.01; fp.out = p.injury_status; }
  fp.injury = p.injury_status ?? null;
  return fp;
};
const teamPlayers = (t) => [...(t?.starters ?? []), ...(t?.bench ?? [])].filter(Boolean).map(asPlayer);
const me = snapshot.teams.find((t) => t.roster_id === snapshot.my_roster_id);
const oppTeam = week === snapshot.week && snapshot.matchup?.opponent ? snapshot.teams.find((t) => t.roster_id === snapshot.matchup.opponent.roster_id) : null;
const mine = teamPlayers(me), theirs = oppTeam ? teamPlayers(oppTeam) : [];
const best = bestLineupToWin(model, slots, mine, theirs);

const r1 = (x) => Math.round(x * 10) / 10;
const range = (p) => `${Math.max(0, Math.round(p.mu - 0.674 * p.sd))}–${Math.round(p.mu + 0.674 * p.sd)}`;
const line = (slot, p) => p
  ? `  ${slot.padEnd(10)} ${p.name.padEnd(24)} ${String(r1(p.mu)).padStart(5)}  (${range(p)})  Sleeper ${String(r1(p.proj)).padStart(4)}  ${p.opp ? `vs ${p.opp}` : 'no game'}${p.itt != null ? `, team expected to score ${p.itt}` : ''}${p.injury ? `  [${p.injury}]` : ''}`
  : `  ${slot.padEnd(10)} —`;

console.log(`Week ${week} forecast — model fitted on every game before this week (2 seasons).`);
if (best.opponent) {
  const o = lineupStats(model, best.opponent);
  console.log(`vs ${oppTeam.owner}: expected ${r1(best.mu)} to ${r1(o.mu)} — win probability ${Math.round(best.p * 100)}%`);
}
console.log('\nBEST LINEUP (Sleeper order) — expected points (middle-half range)');
for (const l of best.lineup) console.log(line(l.slot, l.player));
const started = new Set(best.lineup.map((l) => l.player?.id).filter(Boolean));
const bench = mine.filter((p) => !started.has(p.id)).sort((a, b) => b.mu - a.mu);
console.log('\nBENCH');
for (const p of bench) console.log(line(p.position, p));

if (best.opponent) {
  const L = best.lineup.map((l) => l.player).filter(Boolean);
  const base = winProbability(model, L, best.opponent).p;
  console.log('\nEVERY SWAP — what putting a bench player in does to the win probability (coin flip = within 1.5 points of win%)');
  const rowsOut = [];
  for (const b of bench) for (const l of best.lineup) {
    if (!l.player || !SLOT_ELIGIBILITY[l.slot]?.includes(b.position) || b.mu <= 0) continue;
    const L2 = L.map((p) => (p.id === l.player.id ? b : p));
    const d = (winProbability(model, L2, best.opponent).p - base) * 100;
    rowsOut.push({ d, text: `  ${b.name} for ${l.player.name} (${l.slot}): ${d >= 0 ? '+' : ''}${d.toFixed(1)} win%, ${r1(b.mu - l.player.mu)} expected points${Math.abs(d) < 1.5 ? '  ← coin flip' : ''}` });
  }
  rowsOut.sort((a, b) => b.d - a.d).slice(0, 8).forEach((x) => console.log(x.text));
  console.log('\nTHEIR LINEUP (their best by the same model)');
  for (const p of best.opponent) console.log(`  ${p.position.padEnd(4)} ${p.name.padEnd(24)} ${String(r1(p.mu)).padStart(5)}  (${range(p)})`);
}

if (process.argv.includes('--free')) {
  console.log('\nFREE AGENTS — best available at each position against my starter there');
  for (const [pos, list] of Object.entries(snapshot.available ?? {})) {
    const fa = list.map(asPlayer).filter((p) => p.mu > 0).sort((a, b) => b.mu - a.mu).slice(0, 3);
    const mineAt = best.lineup.filter((l) => l.player?.position === pos).map((l) => l.player).sort((a, b) => a.mu - b.mu)[0];
    if (fa.length) console.log(`  ${pos.padEnd(4)} ${fa.map((p) => `${p.name} ${r1(p.mu)}`).join(', ')}${mineAt ? `   (my weakest starter: ${mineAt.name} ${r1(mineAt.mu)})` : ''}`);
  }
}
console.log('\nRanges are the middle half of likely outcomes. Projections move all week; the call is made on the latest run before kickoff.');
