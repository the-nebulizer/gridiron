// Expected points for any player in any week, with an honest range.
//
// Why: the lineup used to be set from the Sleeper projection, with a matchup
// ratio beside it that was only ever a second opinion. On 2026-12-13 that
// ratio, built from a backup's cameo games, kept Anthony Richardson (31.9)
// behind Kirk Cousins (6.5) at SUPER_FLEX. Ben's instruction: cover every
// player at every position, work out what each is actually likely to score,
// decide on that, and say how sure it is.
//
// Inputs are all in the snapshot: projection (production[id].proj), the games
// he has played with his snap share (pts, snap), what each defense allows his
// position (defense_vs_position) and who he faces (team_schedule).
//
// The estimate blends the projection with an opponent-adjusted read of his own
// role games, trusting the second only as far as the sample goes:
//   form    recency-weighted points in games he held his role (games where he
//           played far less than his usual share are cameos and are dropped)
//   opp     form restated for this opponent: his opponents so far allowed X on
//           average, this one allows Y; 60% of that gap is believed, since a
//           defense's average is itself a handful of games
//   weight  form gets n/(n+4), capped at 50%; with no games it is the
//           projection alone
// The range is a middle-half interval (about the 25th to 75th percentile),
// from his own game-to-game spread pulled toward the position's typical
// spread, widened where projection and form disagree. It is a judgment aid,
// not a calibrated probability: the report says which way it leans in words.
import { weekPoints, CURRENT_WEEK_OUT, ALLOWED_POSITIONS } from './value-core.mjs';

const TYPICAL_SD = { QB: 7.5, RB: 6, WR: 6.5, TE: 5, K: 3.5, DEF: 4.5 };
const RECENCY = 0.85;
const OPP_BELIEF = 0.6;
const FORM_CAP = 0.5;
const PRIOR_GAMES = 4;
const r1 = (x) => Math.round(x * 10) / 10;

function median(a) { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; }

// Weeks in which he held his usual role.
export function formGames(snapshot, player) {
  const prod = snapshot.production?.[player?.id] ?? {};
  const pts = prod.pts ?? {};
  const snap = prod.snap ?? {};
  const shares = Object.keys(pts).map((w) => snap[w]).filter((x) => typeof x === 'number');
  const usual = median(shares);
  const floor = player?.position === 'QB' ? 0.5 : usual != null ? usual * 0.5 : 0;
  return Object.keys(pts).map(Number).sort((a, b) => a - b)
    .filter((w) => typeof snap[w] !== 'number' || snap[w] >= floor)
    .map((w) => ({ week: w, pts: pts[w], snap: snap[w] ?? null }));
}

export function expectedPoints(snapshot, player, week = snapshot.week) {
  const pos = player?.position;
  const notes = [];
  const proj = weekPoints(snapshot, player, week);
  const base = { id: player?.id, name: player?.name, position: pos, week };
  if (!proj) {
    const why = week === snapshot.week && CURRENT_WEEK_OUT.test(player?.injury_status ?? '') ? `${player.injury_status} this week` : 'bye, or the projection is zero';
    return { ...base, mean: 0, low: 0, high: 0, confidence: 'certain', games: 0, notes: [why], proj: 0 };
  }
  const games = formGames(snapshot, player);
  const dvp = snapshot.defense_vs_position ?? {};
  const raw = snapshot.team_schedule?.[player.team]?.[week];
  const opp = raw && raw !== 'BYE' ? raw.replace(/^@/, '') : null;
  const allowsOpp = opp ? dvp[opp]?.[pos]?.avg : null;
  const played = snapshot.team_schedule_played?.[player.team] ?? {};
  const teamChanged = Object.keys(snapshot.production?.[player.id]?.pts ?? {}).some((w) => snapshot.production[player.id].pts[w] && played[w] === 'BYE');
  const usable = teamChanged ? [] : games;
  if (teamChanged) notes.push('changed teams mid-season, so his earlier games are not read against this schedule');

  let wsum = 0, fsum = 0, asum = 0, awsum = 0;
  const latest = usable.length ? usable[usable.length - 1].week : 0;
  for (const g of usable) {
    const w = RECENCY ** (latest - g.week);
    wsum += w; fsum += w * g.pts;
    const faced = played[g.week];
    const allowed = faced && faced !== 'BYE' ? dvp[faced.replace(/^@/, '')]?.[pos]?.avg : null;
    if (typeof allowed === 'number' && allowed > 0) { asum += w * allowed; awsum += w; }
  }
  const n = usable.length;
  const form = n ? fsum / wsum : null;
  let formForOpp = form;
  if (form != null && allowsOpp && awsum) {
    const avgFaced = asum / awsum;
    formForOpp = form * (1 + OPP_BELIEF * (allowsOpp / avgFaced - 1));
  }
  const wf = form == null ? 0 : Math.min(FORM_CAP, n / (n + PRIOR_GAMES));
  let mean = form == null ? proj : (1 - wf) * proj + wf * formForOpp;

  // spread
  const sd0 = TYPICAL_SD[pos] ?? 6;
  let sdObs = 0;
  if (n > 1) { const m = usable.reduce((a, g) => a + g.pts, 0) / n; sdObs = Math.sqrt(usable.reduce((a, g) => a + (g.pts - m) ** 2, 0) / (n - 1)); }
  const dof = Math.max(n - 1, 0);
  let sd = Math.sqrt((dof * sdObs ** 2 + PRIOR_GAMES * sd0 ** 2) / (dof + PRIOR_GAMES));
  const disagree = form == null ? 0 : Math.abs(proj - formForOpp);
  sd = Math.sqrt(sd ** 2 + (0.25 * disagree) ** 2);
  if (!ALLOWED_POSITIONS.includes(pos)) sd = sd0;

  let low = Math.max(0, mean - 0.67 * sd), high = mean + 0.67 * sd;

  const inj = player.injury_status;
  if (/^questionable$/i.test(inj ?? '') && week === snapshot.week) { mean *= 0.9; low = 0; notes.push('Questionable: a real chance he does not play, so the low end is zero'); }

  if (n < 3 && !teamChanged) notes.push(`only ${n} game${n === 1 ? '' : 's'} in his role this season, so this leans on the projection`);
  if (form != null && disagree > Math.max(4, 0.3 * proj)) notes.push(`projection (${r1(proj)}) and his own recent form (${r1(formForOpp)}) disagree`);
  const u = snapshot.production?.[player.id]?.usage;
  if (u?.last3?.snap_pct != null && u?.season?.snap_pct != null && u.last3.snap_pct < u.season.snap_pct - 15) notes.push('his snap share has fallen recently');
  if (u?.last3?.snap_pct != null && u?.season?.snap_pct != null && u.last3.snap_pct > u.season.snap_pct + 15) notes.push('his snap share has risen recently');

  let confidence = 'medium';
  if (n >= 6 && disagree <= Math.max(3, 0.2 * proj) && sd / Math.max(mean, 1) < 0.5) confidence = 'high';
  if (n < 3 || disagree > Math.max(6, 0.4 * proj) || /^questionable$/i.test(inj ?? '')) confidence = 'low';

  return { ...base, mean: r1(mean), low: r1(low), high: r1(high), confidence, games: n, proj: r1(proj), form: form == null ? null : r1(form), form_vs_opp: formForOpp == null ? null : r1(formForOpp), opponent: opp, notes };
}

// Two players' calls are a toss-up when the gap in expectation is small
// against how far either could land.
export function tossUp(a, b) {
  const spread = (a.high - a.low + b.high - b.low) / 2;
  return Math.abs(a.mean - b.mean) < 0.35 * spread;
}
