// Runs the forecast model against the live league: loads the data, fits the model
// as of this week, forecasts every player for every remaining week, and answers
// the roster questions — this week's lineup, title odds, and what any add, drop,
// trade or rival pickup does to them. Used by sync.mjs (snapshot.forecast) and
// forecast.mjs (the command line). Why this model: docs/MODEL.md.
import { CURRENT_WEEK_OUT, remainingWeeks, bestLineup } from './value-core.mjs';
import { loadModelRows } from './forecast-data.mjs';
import { buildModel, forecastPlayer, seasonOutlook } from './forecast-core.mjs';
import * as sleeper from './sleeper.mjs';

const r1 = (x) => Math.round(x * 10) / 10;

export async function prepare({ root, snapshot, config }) {
  const season = Number(snapshot.season);
  const week = snapshot.week;
  const weeks = remainingWeeks(snapshot);
  const league = await sleeper.getLeague(config.league_id);
  const prev = league.previous_league_id ? await sleeper.getLeague(league.previous_league_id).catch(() => null) : null;
  const rows = await loadModelRows({ root, season, week, scoring: snapshot.league.scoring, prevSeason: prev ? Number(prev.season) : null, prevScoring: prev?.scoring_settings ?? null, forecastWeeks: weeks });
  const model = buildModel(rows, season, week);
  const byWeek = new Map(weeks.map((w) => [w, new Map(rows.filter((r) => r.season === season && r.w === w).map((r) => [r.id, r]))]));
  const slots = snapshot.league.roster_positions.filter((s) => !['BN', 'IR', 'TAXI'].includes(s));

  // A player as forecast for a week. No row = no game that week (bye) or no projection.
  const playerFor = (p, w) => {
    const fp = forecastPlayer(model, byWeek.get(w)?.get(p.id), { id: p.id, name: p.name, position: p.position });
    if (w === week && CURRENT_WEEK_OUT.test(p.injury_status ?? '')) { fp.mu = 0; fp.sd = 0.01; fp.out = p.injury_status; }
    fp.injury = p.injury_status ?? null;
    // A free agent being considered is scored on the average of the forecast and Sleeper's
    // projection. Picking the best of a hundred noisy estimates flatters the winner; the
    // 2026-12-16 backtest (research/2026-12-16-active-models) found adds chosen this way
    // gained +1.73 a week against +1.15 for the forecast alone (docs/MODEL.md).
    if (p._candidate && fp.mu > 0) { fp.mu = (fp.mu + fp.proj) / 2; fp.sd = model.sdOf(fp.position, fp.mu); }
    return fp;
  };

  // Future regular-season pairings come from Sleeper's schedule; playoff rounds from the bracket.
  const regularWeeks = weeks.filter((w) => w < (snapshot.league.playoff_week_start ?? 15));
  const schedule = {};
  for (const w of regularWeeks) schedule[w] = await sleeper.getMatchups(config.league_id, w).catch(() => []);

  return { season, week, weeks, model, byWeek, slots, playerFor, schedule, snapshot };
}

// Every player the league could put on a roster, forecast for every remaining week.
export function forecastTable(ctx) {
  const { snapshot, weeks, playerFor } = ctx;
  const people = new Map();
  for (const t of snapshot.teams) for (const p of [...t.starters, ...t.bench, ...(t.reserve ?? [])]) if (p) people.set(p.id, p);
  for (const list of Object.values(snapshot.available ?? {})) for (const p of list) people.set(p.id, p);
  for (const p of snapshot.trending?.adds ?? []) if (p?.id) people.set(p.id, p);
  const out = {};
  for (const w of weeks) {
    out[w] = {};
    for (const p of people.values()) { const f = playerFor(p, w); if (f.mu > 0) out[w][p.id] = [r1(f.mu), r1(f.sd)]; }
  }
  return out;
}

const activeOf = (t) => [...(t?.starters ?? []), ...(t?.bench ?? [])].filter(Boolean);

// Who I could face each remaining week, as rosters (lists of snapshot players).
// `rosters` lets a caller swap in a changed roster for any team (a trade, a rival's pickup).
export function seasonPlan(ctx, rosters) {
  const { snapshot, weeks, schedule } = ctx;
  const me = snapshot.my_roster_id;
  const start = snapshot.league.playoff_week_start ?? 15;
  const teamPlayers = (rid) => rosters.get(rid) ?? [];
  const plan = [];
  const bracket = snapshot.playoff_bracket ?? null;
  const eliminated = new Set((bracket ?? []).map((g) => g.l).filter((x) => x != null));
  const inBracket = new Set((bracket ?? []).flatMap((g) => [g.t1, g.t2]).filter((x) => typeof x === 'number'));
  for (const w of weeks) {
    if (w < start) {
      const ms = schedule[w] ?? [];
      const mine = ms.find((m) => m.roster_id === me);
      const opp = mine?.matchup_id != null ? ms.find((m) => m.matchup_id === mine.matchup_id && m.roster_id !== me) : null;
      plan.push({ week: w, kind: 'regular', oppIds: opp ? [opp.roster_id] : [], median: !!snapshot.league.median_matchup });
      continue;
    }
    if (bracket?.length && eliminated.has(me)) break; // out of the playoffs: nothing left to win
    const round = w - start + 1;
    let oppIds;
    if (w === snapshot.week && snapshot.matchup?.opponent) oppIds = [snapshot.matchup.opponent.roster_id];
    else if (bracket?.length) {
      const path = bracketPath(bracket, me, round);
      if (path === 'bye') continue;
      oppIds = (path ?? [...inBracket]).filter((rid) => rid !== me && !eliminated.has(rid));
    } else oppIds = [...snapshot.teams].filter((t) => t.roster_id !== me).sort((a, b) => parseInt(b.record) - parseInt(a.record) || b.fpts - a.fpts).slice(0, (snapshot.league.playoff_teams ?? 7) - 1).map((t) => t.roster_id);
    plan.push({ week: w, kind: 'playoff', oppIds, median: false });
  }
  return plan.map((wk) => ({
    week: wk.week, kind: wk.kind,
    opponents: wk.oppIds.map((rid) => teamPlayers(rid).map((p) => ctx.playerFor(p, wk.week))),
    medianMu: wk.median ? medianOf(ctx, rosters, wk.week) : null,
  }));
}

// Who I could meet in a playoff round, following the bracket: the teams that can
// reach the other side of my game in that round. 'bye' when I have no game that round.
export function bracketPath(bracket, me, round) {
  const games = bracket.filter((g) => !g.p || g.p === 1); // the title path only
  const teamsOf = (ref, depth = 0) => {
    if (depth > 6 || !ref) return [];
    const g = games.find((x) => x.m === (ref.w ?? ref.l));
    if (!g) return [];
    if (g.w != null && ref.w != null) return [g.w];
    return [...(typeof g.t1 === 'number' ? [g.t1] : teamsOf(g.t1_from, depth + 1)), ...(typeof g.t2 === 'number' ? [g.t2] : teamsOf(g.t2_from, depth + 1))];
  };
  const side = (g, k) => (typeof g[k] === 'number' ? [g[k]] : teamsOf(g[`${k}_from`]));
  const inRound = games.filter((g) => g.r === round && !(g.t1_from?.l || g.t2_from?.l));
  for (const g of inRound) {
    const a = side(g, 't1'), b = side(g, 't2');
    if (a.includes(me)) return b;
    if (b.includes(me)) return a;
  }
  const playsEarlier = games.some((g) => g.r < round && (g.t1 === me || g.t2 === me));
  return round === 1 && !playsEarlier ? 'bye' : null;
}

function medianOf(ctx, rosters, w) {
  const totals = [...rosters.entries()].filter(([rid]) => rid !== ctx.snapshot.my_roster_id)
    .map(([, ps]) => bestLineup(ctx.slots, ps.map((p) => ctx.playerFor(p, w)), (x) => x.mu).total).sort((a, b) => a - b);
  return totals.length ? totals[Math.floor(totals.length / 2)] : null;
}

export function currentRosters(snapshot) {
  return new Map(snapshot.teams.map((t) => [t.roster_id, activeOf(t)]));
}

// My season outlook for a given set of rosters (mine included).
export function outlookFor(ctx, rosters) {
  const plan = seasonPlan(ctx, rosters);
  const mine = rosters.get(ctx.snapshot.my_roster_id);
  return seasonOutlook(ctx.model, ctx.slots, plan, (w) => mine.map((p) => ctx.playerFor(p, w)));
}

// The same for any team (used for a trade partner's side).
export function outlookForTeam(ctx, rosters, rid) {
  const swapped = new Map(rosters);
  const me = ctx.snapshot.my_roster_id;
  // Re-centre the plan on `rid`: easiest honest proxy is its expected points per week.
  const ps = rosters.get(rid) ?? [];
  return ctx.weeks.map((w) => ({ week: w, mu: bestLineup(ctx.slots, ps.map((p) => ctx.playerFor(p, w)), (x) => x.mu).total }));
}

const benchRoom = (snapshot, mine) => {
  const cap = snapshot.league.roster_positions.filter((s) => s !== 'IR' && s !== 'TAXI').length;
  return cap - mine.length;
};

// Every way to make room for `add` (each possible drop, or none if a spot is open), ranked
// by what it does to the objective. Δ values are in the objective's units (expected wins in
// the regular season; title odds in the playoffs), plus this week's win probability.
export function addOptions(ctx, addPlayer, { drops = null } = {}) {
  const { snapshot } = ctx;
  const add = { ...addPlayer, _candidate: true };
  const rosters = currentRosters(snapshot);
  const me = snapshot.my_roster_id;
  const mine = rosters.get(me);
  const base = outlookFor(ctx, rosters);
  const options = [];
  const candidates = drops ?? [...(benchRoom(snapshot, mine) > 0 ? [null] : []), ...mine.map((p) => p.id)];
  for (const dropId of candidates) {
    const next = new Map(rosters);
    next.set(me, mine.filter((p) => p.id !== dropId).concat([add]));
    const o = outlookFor(ctx, next);
    options.push({ drop: dropId, drop_name: dropId ? mine.find((p) => p.id === dropId)?.name : '(open spot)', delta: o.objective - base.objective, delta_now: (o.weeks[0]?.p ?? 0) - (base.weeks[0]?.p ?? 0), outlook: o });
  }
  options.sort((a, b) => b.delta - a.delta || b.delta_now - a.delta_now);
  return { base, options };
}

// What a trade does to me, week by week and in the objective, and to the partner.
export function tradeOptions(ctx, give, get) {
  const { snapshot } = ctx;
  const rosters = currentRosters(snapshot);
  const me = snapshot.my_roster_id;
  const partner = snapshot.teams.find((t) => t.roster_id !== me && get.every((id) => activeOf(t).some((p) => p.id === id)));
  if (!partner) throw new Error('trade: no single team holds every player in --get');
  const mine = rosters.get(me), theirs = rosters.get(partner.roster_id);
  const giveP = mine.filter((p) => give.includes(p.id)), getP = theirs.filter((p) => get.includes(p.id));
  const next = new Map(rosters);
  next.set(me, mine.filter((p) => !give.includes(p.id)).concat(getP));
  next.set(partner.roster_id, theirs.filter((p) => !get.includes(p.id)).concat(giveP));
  const base = outlookFor(ctx, rosters), after = outlookFor(ctx, next);
  const pb = outlookForTeam(ctx, rosters, partner.roster_id), pa = outlookForTeam(ctx, next, partner.roster_id);
  return { partner: partner.owner, base, after, delta: after.objective - base.objective,
    partner_by_week: pa.map((x, i) => ({ week: x.week, delta: r1(x.mu - pb[i].mu) })) };
}

// Blocking: what it costs me if a rival who could stand between me and the title picks up
// this free agent (with their own best drop). Only rivals I could still face are checked.
export function blockValue(ctx, addPlayer) {
  const { snapshot } = ctx;
  const add = { ...addPlayer, _candidate: true };
  const rosters = currentRosters(snapshot);
  const base = outlookFor(ctx, rosters);
  const plan = seasonPlan(ctx, rosters);
  const rivals = new Set();
  for (const t of snapshot.teams) if (t.roster_id !== snapshot.my_roster_id) rivals.add(t.roster_id);
  const out = [];
  for (const rid of rivals) {
    const theirs = rosters.get(rid);
    // their best drop: the one that leaves their best lineups highest
    let bestNext = null, bestGain = -Infinity;
    for (const d of theirs) {
      const ps = theirs.filter((p) => p.id !== d.id).concat([add]);
      const gain = ctx.weeks.reduce((s, w) => s + bestLineup(ctx.slots, ps.map((p) => ctx.playerFor(p, w)), (x) => x.mu).total - bestLineup(ctx.slots, theirs.map((p) => ctx.playerFor(p, w)), (x) => x.mu).total, 0);
      if (gain > bestGain) { bestGain = gain; bestNext = ps; }
    }
    if (!(bestGain > 0.05)) continue;
    const next = new Map(rosters); next.set(rid, bestNext);
    const o = outlookFor(ctx, next);
    const cost = base.objective - o.objective;
    if (cost > 1e-4) out.push({ roster_id: rid, owner: snapshot.teams.find((t) => t.roster_id === rid).owner, their_gain: r1(bestGain), my_cost: cost });
  }
  out.sort((a, b) => b.my_cost - a.my_cost);
  return { base, rivals: out };
}
