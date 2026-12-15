// How spread out are outcomes, and which players move together? Residuals vs the best point model.
import fs from 'node:fs';
const S = (process.env.BT_DIR ?? 'data/backtest');
import { rows, POS, MIN, predict } from './engine.mjs';
const M = 'vegas_xfp';
const P = rows.filter(r => r.played && r.proj >= MIN[r.pos] * 0.6);
for (const r of P) { r.pred = predict(M, r); r.res = r.act - r.pred; }
// 1) spread model: sd = a + b*pred per position, walk-forward; compare log-likelihood vs constant sd and vs player-specific shrunk sd
const ll = (x, mu, sd) => -0.5 * Math.log(2 * Math.PI * sd * sd) - (x - mu) ** 2 / (2 * sd * sd);
const out = {}; const sdModel = {};
for (const pos of POS) {
  const ev = P.filter(r => r.pos === pos && ((r.season === 2025 && r.w >= 5) || (r.season === 2026 && r.w >= 5)));
  let L = { const: 0, lin: 0, player: 0 }, cov = { const: [0, 0], lin: [0, 0] }; const n = ev.length;
  for (const r of ev) {
    const tr = P.filter(x => x.pos === pos && x.t < r.t);
    // (cache by t)
  }
  // faster: group by t
  const ts = [...new Set(ev.map(r => r.t))].sort();
  for (const T of ts) {
    const tr = P.filter(x => x.pos === pos && x.t < T); if (tr.length < 100) continue;
    const sd0 = Math.sqrt(tr.reduce((a, x) => a + x.res ** 2, 0) / tr.length);
    // linear fit of |res| on pred
    let sx = 0, sy = 0, sxx = 0, sxy = 0; for (const x of tr) { const y = Math.abs(x.res) * Math.sqrt(Math.PI / 2); sx += x.pred; sy += y; sxx += x.pred ** 2; sxy += x.pred * y; }
    const b = (tr.length * sxy - sx * sy) / (tr.length * sxx - sx * sx), a = (sy - b * sx) / tr.length;
    sdModel[pos] = { a, b, sd0 };
    for (const r of ev.filter(r => r.t === T)) {
      const sdl = Math.max(1, a + b * r.pred);
      const own = P.filter(x => x.id === r.id && x.t < T); const k = 6;
      const sdp = Math.sqrt((own.reduce((s, x) => s + x.res ** 2, 0) + k * sdl * sdl) / (own.length + k));
      L.const += ll(r.act, r.pred, sd0); L.lin += ll(r.act, r.pred, sdl); L.player += ll(r.act, r.pred, sdp);
      const inside = (sd) => Math.abs(r.res) <= 0.674 * sd; cov.const[0] += inside(sd0); cov.lin[0] += inside(sdl); cov.const[1]++; cov.lin[1]++;
    }
  }
  out[pos] = { n, ll_const: (L.const / n).toFixed(3), ll_linear: (L.lin / n).toFixed(3), ll_player: (L.player / n).toFixed(3), cover50_const: (100 * cov.const[0] / cov.const[1]).toFixed(0), cover50_linear: (100 * cov.lin[0] / cov.lin[1]).toFixed(0), a: sdModel[pos].a.toFixed(2), b: sdModel[pos].b.toFixed(3) };
}
console.log('Spread models (higher log-lik is better; 50% interval should cover 50%):'); console.table(out);
// 2) correlations of residuals for players in the same game
const byGame = {}; for (const r of P) if (r.gid) (byGame[`${r.season}:${r.gid}`] ??= []).push(r);
const acc = {};
for (const L of Object.values(byGame)) for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length; j++) {
  const a = L[i], b = L[j]; const same = a.team === b.team ? 'same' : 'opp';
  const [p1, p2] = [a.pos, b.pos].sort(); const key = `${same}:${p1}-${p2}`;
  (acc[key] ??= []).push([a.res, b.res]);
}
const corr = {};
for (const [k, v] of Object.entries(acc)) { if (v.length < 60) continue; const n = v.length; const mx = v.reduce((s, x) => s + x[0], 0) / n, my = v.reduce((s, x) => s + x[1], 0) / n; let sxy = 0, sxx = 0, syy = 0; for (const [x, y] of v) { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; syy += (y - my) ** 2; } const r = sxy / Math.sqrt(sxx * syy); corr[k] = { r: +r.toFixed(3), n, t: +(r * Math.sqrt((n - 2) / (1 - r * r))).toFixed(1) }; }
console.log('\nResidual correlation, players in the same game (t>2 = real):');
for (const [k, v] of Object.entries(corr).sort((a, b) => Math.abs(b[1].r) - Math.abs(a[1].r))) console.log(`  ${k.padEnd(14)} r ${String(v.r).padStart(6)}  n ${String(v.n).padStart(5)}  t ${v.t}`);
fs.writeFileSync(`${S}/m2/varparams.json`, JSON.stringify({ sd: sdModel, corr }));
