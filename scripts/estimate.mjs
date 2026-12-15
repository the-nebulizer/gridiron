#!/usr/bin/env node
// Expected points with a range, for every player on my roster (and the free
// agents worth a look), for one week. See scripts/estimate-core.mjs.
//   node scripts/estimate.mjs [--week N] [--pos QB] [--free]
import { readFileSync } from 'node:fs';
import { expectedPoints, tossUp } from './estimate-core.mjs';
import { activeRoster, bestLineup } from './value-core.mjs';

const snapshot = JSON.parse(readFileSync(new URL('../data/league/snapshot.json', import.meta.url), 'utf8'));
const arg = (k) => { const i = process.argv.indexOf(k); return i > -1 ? process.argv[i + 1] : null; };
const week = Number(arg('--week') ?? snapshot.week);
const posFilter = arg('--pos');
const slots = snapshot.league.roster_positions.filter((s) => !['BN', 'IR'].includes(s));
const me = activeRoster(snapshot);
const est = new Map(me.map((p) => [p.id, expectedPoints(snapshot, p, week)]));
const lineup = bestLineup(slots, me, (p) => est.get(p.id).mean);
const slotOf = new Map(lineup.lineup.filter((l) => l.player).map((l) => [l.player.id, l.slot]));
const fmt = (e) => `${String(e.mean).padStart(5)}  ${String(e.low).padStart(4)}–${String(e.high).padEnd(4)} ${e.confidence.padEnd(9)} ${e.opponent ?? 'BYE'}`;
console.log('NOTE: superseded by scripts/forecast.mjs, which a two-season backtest chose over this blend (docs/MODEL.md). Kept for comparison only.\n');
console.log(`Week ${week}: expected points (middle-half range). Lineup total ≈ ${Math.round(lineup.total * 10) / 10}\n`);
console.log('BEST LINEUP BY EXPECTED POINTS (Sleeper order)');
for (const l of lineup.lineup) { if (!l.player) { console.log(`  ${l.slot.padEnd(10)} —`); continue; } const e = est.get(l.player.id); console.log(`  ${l.slot.padEnd(10)} ${l.player.name.padEnd(24)} ${fmt(e)}`); }
console.log('\nBENCH');
for (const p of me.filter((p) => !slotOf.has(p.id)).sort((a, b) => est.get(b.id).mean - est.get(a.id).mean)) { const e = est.get(p.id); if (!posFilter || p.position === posFilter) console.log(`  ${p.position.padEnd(4)} ${p.name.padEnd(24)} ${fmt(e)}`); }
console.log('\nTOSS-UPS (bench player who could fill a started slot, gap small against the spread)');
let any = false;
for (const [id, slot] of slotOf) for (const b of me.filter((p) => !slotOf.has(p.id))) {
  const s = est.get(id), e = est.get(b.id);
  if (e.mean > 0 && (b.position === me.find((p) => p.id === id).position || ['FLEX', 'SUPER_FLEX'].includes(slot)) && tossUp(s, e)) { any = true; console.log(`  ${slot}: ${s.name} ${s.mean} (${s.low}–${s.high}) vs ${e.name} ${e.mean} (${e.low}–${e.high})`); }
}
if (!any) console.log('  none');
console.log('\nNOTES');
for (const p of me) { const e = est.get(p.id); if (e.notes.length && (!posFilter || p.position === posFilter)) console.log(`  ${p.name}: ${e.notes.join('; ')}`); }
if (process.argv.includes('--free')) {
  console.log('\nFREE AGENTS (top by expected points)');
  for (const [pos, list] of Object.entries(snapshot.available)) {
    if (posFilter && pos !== posFilter) continue;
    const rows = list.map((p) => expectedPoints(snapshot, p, week)).sort((a, b) => b.mean - a.mean).slice(0, 5);
    console.log(`  ${pos}`); for (const e of rows) console.log(`    ${e.name.padEnd(24)} ${fmt(e)}`);
  }
}
