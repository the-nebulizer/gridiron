#!/usr/bin/env node
// The roster decision tool. One model (docs/MODEL.md) for every question:
//
//   node scripts/forecast.mjs                       # this week's lineup to win, every swap, title odds
//   node scripts/forecast.mjs --free                # + best free agent at each position
//   node scripts/forecast.mjs --waivers [--pos K]   # every free agent worth adding, with its best drop
//   node scripts/forecast.mjs --add <id> [--drop <id>]  # every way to make room for one player
//   node scripts/forecast.mjs --trade --give <ids> --get <ids>   # both sides, week by week
//   node scripts/forecast.mjs --block [--player <id>]  # what a rival's pickup would cost me
//
// Every move is judged on one number: expected wins over the remaining regular season
// while there is one, then the chance of winning every remaining playoff game.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SLOT_ELIGIBILITY } from './outlook-core.mjs';
import { bestLineupToWin, winProbability, lineupStats } from './forecast-core.mjs';
import { prepare, currentRosters, outlookFor, addOptions, tradeOptions, blockValue } from './forecast-run.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const snapshot = JSON.parse(await readFile(path.join(root, 'data', 'league', 'snapshot.json'), 'utf8'));
const config = JSON.parse(await readFile(path.join(root, 'config.json'), 'utf8'));
const argv = process.argv.slice(2);
const opt = (k) => { const i = argv.indexOf(k); return i > -1 ? argv[i + 1] : null; };
const has = (k) => argv.includes(k);
const ids = (s) => (s ?? '').split(',').map((x) => x.trim()).filter(Boolean);

const ctx = await prepare({ root, snapshot, config });
const { model, week, slots, playerFor } = ctx;
const r1 = (x) => Math.round(x * 10) / 10;
const pct = (x) => (x == null ? '—' : `${Math.round(x * 100)}%`);

function findPlayer(id) {
  for (const t of snapshot.teams) for (const p of [...t.starters, ...t.bench, ...(t.reserve ?? [])]) if (p?.id === id) return p;
  for (const list of Object.values(snapshot.available ?? {})) { const p = list.find((x) => x.id === id); if (p) return p; }
  const t = (snapshot.trending?.adds ?? []).find((x) => x.id === id); if (t) return t;
  throw new Error(`unknown player id ${id}`);
}
const rosters = currentRosters(snapshot);
const base = outlookFor(ctx, rosters);
const objectiveName = base.expectedWins != null ? 'expected wins' : 'title odds';
const fmtDelta = (d) => base.expectedWins != null ? `${d >= 0 ? '+' : ''}${d.toFixed(2)} wins` : `${d >= 0 ? '+' : ''}${(d * 100).toFixed(1)} pts of title odds`;
const outlookLine = (o) => o.weeks.map((w) => `W${w.week} ${w.kind === 'playoff' ? 'win' : 'H2H'} ${pct(w.p)}${w.pMedian != null ? ` / median ${pct(w.pMedian)}` : ''}${w.opponents > 1 ? ` (vs ${w.opponents} possible)` : ''}`).join(' · ');

function lineupView() {
  const me = snapshot.teams.find((t) => t.roster_id === snapshot.my_roster_id);
  const mine = rosters.get(snapshot.my_roster_id).map((p) => playerFor(p, week));
  const oppT = snapshot.matchup?.opponent ? snapshot.teams.find((t) => t.roster_id === snapshot.matchup.opponent.roster_id) : null;
  const theirs = oppT ? rosters.get(oppT.roster_id).map((p) => playerFor(p, week)) : [];
  const best = bestLineupToWin(model, slots, mine, theirs);
  const range = (p) => `${Math.max(0, Math.round(p.mu - 0.674 * p.sd))}–${Math.round(p.mu + 0.674 * p.sd)}`;
  const line = (slot, p) => p
    ? `  ${slot.padEnd(10)} ${p.name.padEnd(24)} ${String(r1(p.mu)).padStart(5)}  (${range(p)})  Sleeper ${String(r1(p.proj)).padStart(4)}  ${p.opp ? `vs ${p.opp}` : 'no game'}${p.itt != null ? `, team expected to score ${p.itt}` : ''}${p.injury ? `  [${p.injury}]` : ''}`
    : `  ${slot.padEnd(10)} —`;
  console.log(`Week ${week} — model fitted on every game before this week (2 seasons).`);
  if (best.opponent) console.log(`vs ${oppT.owner}: expected ${r1(best.mu)} to ${r1(lineupStats(model, best.opponent).mu)} — win probability ${pct(best.p)}`);
  console.log(`Season: ${outlookLine(base)}${base.titleOdds != null ? ` → title odds ${pct(base.titleOdds)}` : ''}${base.expectedWins != null ? ` → ${r1(base.expectedWins)} expected wins left` : ''}`);
  console.log('\nBEST LINEUP (Sleeper order) — expected points (middle-half range)');
  for (const l of best.lineup) console.log(line(l.slot, l.player));
  const started = new Set(best.lineup.map((l) => l.player?.id).filter(Boolean));
  const bench = mine.filter((p) => !started.has(p.id)).sort((a, b) => b.mu - a.mu);
  console.log('\nBENCH'); for (const p of bench) console.log(line(p.position, p));
  if (best.opponent) {
    const L = best.lineup.map((l) => l.player).filter(Boolean);
    const b0 = winProbability(model, L, best.opponent).p;
    const swaps = [];
    for (const b of bench) for (const l of best.lineup) {
      if (!l.player || !SLOT_ELIGIBILITY[l.slot]?.includes(b.position) || b.mu <= 0) continue;
      const d = (winProbability(model, L.map((p) => (p.id === l.player.id ? b : p)), best.opponent).p - b0) * 100;
      swaps.push({ d, text: `  ${b.name} for ${l.player.name} (${l.slot}): ${d >= 0 ? '+' : ''}${d.toFixed(1)} win%, ${r1(b.mu - l.player.mu)} expected${Math.abs(d) < 1.5 ? '  ← coin flip' : ''}` });
    }
    console.log('\nEVERY SWAP — effect on this week\'s win probability (coin flip = within 1.5 points)');
    swaps.sort((a, b) => b.d - a.d).slice(0, 8).forEach((x) => console.log(x.text));
    console.log('\nTHEIR LINEUP (their best by the same model)');
    for (const p of best.opponent) console.log(`  ${p.position.padEnd(4)} ${p.name.padEnd(24)} ${String(r1(p.mu)).padStart(5)}  (${range(p)})${p.injury ? `  [${p.injury}]` : ''}`);
  }
}

function addView(addId, dropId) {
  const add = findPlayer(addId);
  const { options } = addOptions(ctx, add, { drops: dropId ? [dropId] : null });
  console.log(`Add ${add.name} (${add.position}) — every way to make room, best first. Judged on ${objectiveName}; "now" = this week's win probability.`);
  for (const o of options.slice(0, 12)) console.log(`  drop ${String(o.drop_name).padEnd(24)} ${fmtDelta(o.delta).padStart(24)}   now ${o.delta_now >= 0 ? '+' : ''}${(o.delta_now * 100).toFixed(1)} win%   ${outlookLine(o.outlook)}`);
}

function waiversView(pos) {
  const pool = Object.entries(snapshot.available ?? {}).filter(([p]) => !pos || p === pos).flatMap(([, list]) => list);
  const res = [];
  for (const p of pool) {
    if (!p?.id) continue;
    const f = ctx.weeks.some((w) => playerFor(p, w).mu > 0); if (!f) continue;
    const { options } = addOptions(ctx, p);
    if (options[0]) res.push({ p, o: options[0] });
  }
  res.sort((a, b) => b.o.delta - a.o.delta || b.o.delta_now - a.o.delta_now);
  console.log(`Free agents ranked by ${objectiveName} (each with its best drop). Base: ${base.titleOdds != null ? `title odds ${pct(base.titleOdds)}` : `${r1(base.expectedWins)} expected wins`}.`);
  const good = res.filter((x) => x.o.delta > 1e-4);
  if (!good.length) console.log('  Nobody available improves the roster.');
  for (const { p, o } of good.slice(0, 15)) console.log(`  ${p.position.padEnd(4)} ${p.name.padEnd(24)} drop ${String(o.drop_name).padEnd(22)} ${fmtDelta(o.delta).padStart(24)}   now ${o.delta_now >= 0 ? '+' : ''}${(o.delta_now * 100).toFixed(1)} win%`);
}

function tradeView(give, get) {
  const t = tradeOptions(ctx, give, get);
  console.log(`Trade with ${t.partner}: give ${give.map((i) => findPlayer(i).name).join(', ')}; get ${get.map((i) => findPlayer(i).name).join(', ')}`);
  console.log(`  Me: ${fmtDelta(t.delta)}`);
  console.log(`    before: ${outlookLine(t.base)}`);
  console.log(`    after:  ${outlookLine(t.after)}`);
  const worse = t.after.weeks.filter((w, i) => w.p != null && t.base.weeks[i]?.p != null && w.p < t.base.weeks[i].p - 1e-6);
  if (worse.length) console.log(`  Worse for me in: ${worse.map((w) => `Week ${w.week}`).join(', ')}`);
  console.log(`  ${t.partner}'s best lineup, expected points by week: ${t.partner_by_week.map((x) => `W${x.week} ${x.delta >= 0 ? '+' : ''}${x.delta}`).join(', ')}`);
}

function blockView(playerId) {
  const pool = playerId ? [findPlayer(playerId)] : Object.values(snapshot.available ?? {}).flat();
  const res = [];
  for (const p of pool) {
    if (!p?.id || !ctx.weeks.some((w) => playerFor(p, w).mu > 0)) continue;
    const b = blockValue(ctx, p);
    if (b.rivals.length) res.push({ p, top: b.rivals[0], all: b.rivals });
  }
  res.sort((a, b) => b.top.my_cost - a.top.my_cost);
  console.log(`What it would cost me (${objectiveName}) if a rival picked up each free agent with their best drop:`);
  if (!res.length) console.log('  No free agent would cost me anything in anyone else\'s hands.');
  for (const x of res.slice(0, 12)) console.log(`  ${x.p.position.padEnd(4)} ${x.p.name.padEnd(24)} worst case ${x.top.owner} (+${x.top.their_gain} pts for them): ${fmtDelta(-x.top.my_cost)} for me${x.all.length > 1 ? `; also ${x.all.slice(1, 3).map((r) => r.owner).join(', ')}` : ''}`);
}

if (has('--add')) addView(opt('--add'), opt('--drop'));
else if (has('--waivers')) waiversView(opt('--pos'));
else if (has('--trade')) tradeView(ids(opt('--give')), ids(opt('--get')));
else if (has('--block')) blockView(opt('--player'));
else {
  lineupView();
  if (has('--free')) { console.log(''); waiversView(null); }
}
console.log('\nRanges are the middle half of likely outcomes. Projections move all week; the call is made on the latest run before kickoff.');
