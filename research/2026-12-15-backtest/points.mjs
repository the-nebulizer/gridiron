// Which point model predicts best? Two seasons, walk-forward, player-level.
import { rows, POS, MIN, predict, coefs } from './engine.mjs';
const MODELS = ['raw_proj', 'raw_ewma', 'raw_xfp', 'raw_projOpp', 'raw_est', 'proj', 'vegas', 'xfp', 'form', 'match', 'vegas_xfp', 'full', 'ens:raw_proj+vegas_xfp', 'ens:raw_proj+full', 'ens:vegas+xfp+match'];
const evalRows = rows.filter(r => r.played && r.proj >= MIN[r.pos] && ((r.season === 2025 && r.w >= 5) || (r.season === 2026 && r.w >= 5 && r.w <= 14)));
const res = {};
for (const pos of [...POS, 'ALL']) {
  const v = evalRows.filter(r => pos === 'ALL' ? r.pos !== 'K' && r.pos !== 'DEF' : r.pos === pos);
  res[pos] = {};
  for (const M of MODELS) {
    const pr = v.map(r => predict(M, r));
    const mae = v.reduce((a, r, i) => a + Math.abs(pr[i] - r.act), 0) / v.length;
    const grp = {}; v.forEach((r, i) => (grp[`${r.t}:${r.pos}`] ??= []).push([pr[i], r.act, r.proj]));
    let ok = 0, n = 0, cok = 0, cn = 0;
    for (const L of Object.values(grp)) for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length; j++) {
      const [a, b] = [L[i], L[j]]; if (a[1] === b[1] || a[0] === b[0]) continue; const good = (a[0] > b[0]) === (a[1] > b[1]); n++; ok += good; if (Math.abs(a[2] - b[2]) <= 3) { cn++; cok += good; } }
    res[pos][M] = { mae: mae.toFixed(2), pair: (100 * ok / n).toFixed(1), close: (100 * cok / cn).toFixed(1), n: v.length, cn };
  }
}
for (const [pos, m] of Object.entries(res)) {
  console.log(`\n${pos} (n=${Object.values(m)[0].n}, close pairs=${Object.values(m)[0].cn})   MAE  pick%  close%`);
  for (const [M, x] of Object.entries(m)) console.log(`  ${M.padEnd(26)} ${x.mae.padStart(5)} ${x.pair.padStart(6)} ${x.close.padStart(6)}`);
}
for (const pos of POS) { const c = coefs('full', pos, 202615); console.log('full coefs @W15 2026', pos, c?.map(x => x.toFixed(2)).join(' ')); }
