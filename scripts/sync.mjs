// Pull the whole league state from Sleeper into data/league/snapshot.json,
// with every player ID resolved to a name. This snapshot is the ONLY source
// of truth about rosters and availability — never reason from memory.
//
// Usage: node scripts/sync.mjs [week]
import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import * as sleeper from './sleeper.mjs';
import { buildLeagueBlock, leagueFacts, diffFacts, describeDiff } from './league-facts.mjs';
import { buildOutlook } from './outlook.mjs';
import { scoreLine, defenseAllowed } from './value-core.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(await readFile(path.join(root, 'config.json'), 'utf8'));
const dataDir = path.join(root, 'data');

const state = await sleeper.getState();
const week = Number(process.argv[2]) || state.week || 1;

const [league, rosters, users, matchups, bracket, trendingAdds, trendingDrops, players, schedule] =
  await Promise.all([
    sleeper.getLeague(config.league_id),
    sleeper.getRosters(config.league_id),
    sleeper.getUsers(config.league_id),
    sleeper.getMatchups(config.league_id, week),
    sleeper.getWinnersBracket(config.league_id).catch(() => []),
    sleeper.getTrending('add'),
    sleeper.getTrending('drop'),
    sleeper.getPlayers(path.join(dataDir, 'players.json')),
    sleeper.getSchedule(state.season),
  ]);

// The players dump is refreshed at most daily, so its injury tags can lag by up
// to 24h. Record when it was actually fetched so a skill can weigh that.
const playersCachedAt = (await stat(path.join(dataDir, 'players.json'))).mtime.toISOString();

// Bye weeks come from the schedule, never from the players dump — Sleeper's
// player objects carry no bye field, so reading one there silently yields null
// and invites guessing from memory. Team code -> bye week.
const byes = sleeper.byeWeeks(schedule);
const scheduleTeams = new Set(schedule.flatMap((g) => [g.home, g.away]));

// Each team's game for the CURRENT week, keyed by team code, so a routine can
// look up games[player.team] instead of re-scanning the schedule itself.
// Checked against a raw schedule response (2026-09-18, week 2): every entry
// is exactly {status, date, home, week, game_id, away}, and `date` is a bare
// calendar date ("2026-09-20") — no time-of-day, no timezone, no separate
// kickoff field anywhere in the payload. So `kickoff` below is that date
// string, unchanged, not a real timestamp; never synthesize a time-of-day
// from a slot guess (early/late/SNF/MNF) — a wrong invented kickoff is worse
// than an honestly date-only one for a Sunday check deciding how much time
// is left. A team on bye this week gets no entry, so a lookup miss reads as
// "no game", not as a stale game from last week. Unlike byeWeeks, a canceled
// game still gets an entry here — its status says "canceled" plainly, which
// is more useful to a reader than silence.
function buildGames(schedule, week) {
  const games = {};
  for (const g of schedule) {
    if (g.week !== week) continue;
    games[g.home] = { kickoff: g.date, status: g.status, opponent: g.away, home: true };
    games[g.away] = { kickoff: g.date, status: g.status, opponent: g.home, home: false };
  }
  return Object.fromEntries(Object.entries(games).sort());
}
const games = buildGames(schedule, week);

// Who each NFL team plays, for every week still to come. The full-season
// schedule is fetched on every sync (it is where bye weeks come from) and then
// thrown away except for this week's slice — so "who does Chicago play in
// Week 6" was the one thing a streaming decision needs and the only thing the
// snapshot could not answer. Stored as a compact string per week: "DAL" at
// home, "@DAL" away, "BYE" for the off week, so a bye is stated rather than
// inferred from a missing key.
function buildTeamSchedule(schedule, fromWeek, toWeek = Infinity) {
  const out = {};
  const weeks = new Set();
  for (const g of schedule) {
    if (g.week < fromWeek || g.week > toWeek || g.status === 'canceled') continue;
    weeks.add(g.week);
    (out[g.home] ??= {})[g.week] = g.away;
    (out[g.away] ??= {})[g.week] = `@${g.home}`;
  }
  for (const team of Object.keys(out)) {
    for (const w of weeks) if (!(w in out[team])) out[team][w] = 'BYE';
  }
  return out;
}
const teamSchedule = buildTeamSchedule(schedule, week);
// The same, for the weeks already played: who each team has faced. A
// player's points mean more next to the defenses they came against — see
// matchupAdjusted in value-core.mjs.
const teamSchedulePlayed = buildTeamSchedule(schedule, 1, week - 1);

// Every NFL team's quarterbacks by depth chart, with injury tags. A matchup is
// not only "who does my receiver play" but "who is throwing to him" — a
// backup starting in Week 6 moves every pass-catcher and back on that team,
// and every QB on that team's opponent shapes the game script. Rostered or
// not, this is the one fact about other teams' QBs the lineup call needs, and
// without it a report recalls the starter from memory. Depth 1-3 only.
function buildTeamQbs(players) {
  const out = {};
  for (const [id, p] of Object.entries(players)) {
    if (p.position !== 'QB' || !p.team || p.depth_chart_order == null || p.depth_chart_order > 3) continue;
    (out[p.team] ??= []).push({
      id,
      name: p.full_name || [p.first_name, p.last_name].filter(Boolean).join(' ') || id,
      depth: p.depth_chart_order,
      injury_status: p.injury_status ?? null,
    });
  }
  for (const list of Object.values(out)) list.sort((a, b) => a.depth - b.depth);
  return Object.fromEntries(Object.entries(out).sort());
}
const teamQbs = buildTeamQbs(players);

// The whole season to date, not just this week and last: bid prices, who
// went after whom and every drop-and-rebid are what a block or a trade chip is
// priced on (scripts/denial-core.mjs), and a two-week window forgot them. One
// extra request per week played; the two-week slice below is what every
// older consumer still reads.
const txAllWeeks = Array.from({ length: Math.max(week, 1) }, (_, i) => i + 1);
const txAllRaw = (
  await Promise.all(txAllWeeks.map((w) => sleeper.getTransactions(config.league_id, w).catch(() => [])))
).flat();
const txWeeks = week > 1 ? [week - 1, week] : [week];
const transactionsRaw = txAllRaw.filter((t) => txWeeks.includes(t.leg));

const ownerName = new Map(users.map((u) => [u.user_id, u.display_name]));

function resolve(id) {
  if (id == null || id === '0' || id === '') return null;
  const p = players[id];
  if (!p) {
    // Team defenses are keyed by team code ("BUF") but may be absent from old dumps.
    if (/^[A-Z]{2,3}$/.test(id))
      return { id, name: `${id} DEF`, position: 'DEF', team: id, bye_week: byes.get(id) ?? null };
    return { id, name: `unknown(${id})`, position: null, team: null };
  }
  return {
    id,
    name: p.full_name || [p.first_name, p.last_name].filter(Boolean).join(' ') || id,
    position: p.position ?? null,
    team: p.team ?? null,
    bye_week: byes.get(p.team) ?? null,
    injury_status: p.injury_status ?? null,
  };
}

const allRosteredIds = new Set(rosters.flatMap((r) => r.players ?? []));

const teams = rosters.map((r) => {
  const starters = (r.starters ?? []).map(resolve);
  const starterIds = new Set(r.starters ?? []);
  const reserve = (r.reserve ?? []).map(resolve);
  const reserveIds = new Set(r.reserve ?? []);
  const bench = (r.players ?? [])
    .filter((id) => !starterIds.has(id) && !reserveIds.has(id))
    .map(resolve);
  return {
    roster_id: r.roster_id,
    owner: ownerName.get(r.owner_id) ?? r.owner_id,
    division: r.settings?.division ?? null,
    record: `${r.settings?.wins ?? 0}-${r.settings?.losses ?? 0}${r.settings?.ties ? `-${r.settings.ties}` : ''}`,
    // Sleeper splits points into whole + hundredths; ignoring the decimal
    // part shaves up to 0.99 off every team.
    fpts: (r.settings?.fpts ?? 0) + (r.settings?.fpts_decimal ?? 0) / 100,
    faab_remaining: (league.settings?.waiver_budget ?? 0) - (r.settings?.waiver_budget_used ?? 0),
    starters,
    bench,
    reserve,
  };
});

const myTeam = teams.find((t) => t.roster_id === config.roster_id);
const myMatchup = matchups.find((m) => m.roster_id === config.roster_id);
// A null matchup_id means no game this week (playoff bye, eliminated, week 18).
// Matching on it would pair us with whichever other idle roster comes first —
// a fabricated opponent. No id, no opponent.
const playoffStart = league.settings?.playoff_week_start ?? 15;
const inPlayoffs = week >= playoffStart;
const oppRosterId = inPlayoffs
  ? sleeper.bracketOpponent(bracket, week - playoffStart + 1, config.roster_id)
  : null;
const oppMatchup = inPlayoffs
  ? (oppRosterId != null ? matchups.find((m) => m.roster_id === oppRosterId) : null)
  : myMatchup && myMatchup.matchup_id != null
    ? matchups.find((m) => m.matchup_id === myMatchup.matchup_id && m.roster_id !== config.roster_id)
    : null;
const oppTeam = oppMatchup ? teams.find((t) => t.roster_id === oppMatchup.roster_id) : null;

const transactions = transactionsRaw.map((t) => ({
  week: t.leg,
  // When it actually happened — needed to answer "what changed since I last looked".
  at: t.status_updated ?? t.created ?? null,
  type: t.type,
  status: t.status,
  by: (t.roster_ids ?? []).map((rid) => teams.find((x) => x.roster_id === rid)?.owner ?? rid),
  adds: Object.keys(t.adds ?? {}).map(resolve),
  drops: Object.keys(t.drops ?? {}).map(resolve),
  faab_bid: t.settings?.waiver_bid ?? null,
}));

// Compact season-to-date ledger. Failed claims keep their amount (Sleeper
// records every bid, losers included; a $0 is a real $0 — confirmed by Ben).
const transactionHistory = txAllRaw
  .map((t) => ({
    week: t.leg,
    at: t.status_updated ?? t.created ?? null,
    type: t.type,
    status: t.status,
    by: (t.roster_ids ?? []).map((rid) => teams.find((x) => x.roster_id === rid)?.owner ?? rid),
    adds: Object.keys(t.adds ?? {}).map((id) => { const r = resolve(id); return { id, name: r.name, position: r.position }; }),
    drops: Object.keys(t.drops ?? {}).map((id) => { const r = resolve(id); return { id, name: r.name, position: r.position }; }),
    faab_bid: t.settings?.waiver_bid ?? null,
  }))
  .sort((a, b) => (a.at ?? 0) - (b.at ?? 0));

// `count` used to be called `add_count` on BOTH lists, so a player being cut
// by 400k managers carried an "add_count" of 400k — an invitation to read the
// drop list as interest. Each entry now names its own direction and carries
// the net, because the two run at once and the add count alone flatters a
// player everyone is also cutting.
const addCounts = new Map(trendingAdds.map((t) => [t.player_id, t.count]));
const dropCounts = new Map(trendingDrops.map((t) => [t.player_id, t.count]));
const trendResolve = (list, direction) =>
  list.map((t) => ({
    ...resolve(t.player_id),
    [direction === 'add' ? 'add_count' : 'drop_count']: t.count,
    net_adds: (addCounts.get(t.player_id) ?? 0) - (dropCounts.get(t.player_id) ?? 0),
    rostered_in_league: allRosteredIds.has(t.player_id),
  }));

// Who is actually available, not just who is trending. Candidates used to come
// only from Sleeper's global trending top-100, which in a 12-team league hides
// most of the pool: 81 of 87 unrostered QBs were invisible to /waivers,
// including a listed NFL starter — in a superflex league. The pool is filtered
// to players who could plausibly start (depth chart 1-2, or trending, or a
// defense) and capped per position so it stays cheap to read.
// Kicker and defense are the two positions you STREAM — you pick one for a
// matchup and move on — so the whole unrostered pool is the answer, not a
// popularity-sorted slice of it. There are only 32 of each in the league, of
// which 12 teams roster 13 defenses, so "uncapped" here is about 19 entries.
// Capped at 8, the block showed the eight most-added defenses and hid the
// eleven nobody had noticed — which, for streaming, is precisely where the
// good matchup is. Same mistake in miniature as drawing candidates from
// Sleeper-wide trending, which hid 81 of 87 unrostered QBs.
const POOL_CAP = { QB: 10, RB: 12, WR: 12, TE: 10, K: 32, DEF: 32 };
const availableByPosition = {};
for (const [id, p] of Object.entries(players)) {
  if (allRosteredIds.has(id)) continue;
  const pos = p.position;
  if (!POOL_CAP[pos]) continue;
  if (pos !== 'DEF') {
    if (!p.team) continue;                       // not on an NFL roster
    if (p.status && p.status !== 'Active') continue; // practice squad, inactive
    const depth = p.depth_chart_order;
    if (!(depth != null && depth <= 2) && !addCounts.has(id)) continue;
  }
  const resolved = resolve(id);
  (availableByPosition[pos] ??= []).push({
    ...resolved,
    depth_chart_order: p.depth_chart_order ?? null,
    add_count: addCounts.get(id) ?? 0,
    drop_count: dropCounts.get(id) ?? 0,
    net_adds: (addCounts.get(id) ?? 0) - (dropCounts.get(id) ?? 0),
  });
}
for (const [pos, list] of Object.entries(availableByPosition)) {
  list.sort((a, b) =>
    (a.depth_chart_order ?? 9) - (b.depth_chart_order ?? 9) ||
    b.net_adds - a.net_adds ||
    String(a.name).localeCompare(String(b.name))
  );
  availableByPosition[pos] = list.slice(0, POOL_CAP[pos]);
}

// Points scored so far and projected ahead, in THIS league's scoring, for
// every player a recommendation could touch: all rostered players, the
// free-agent pool, and trending adds. Without it the routines judged players
// on impressions — and named Bryce Young, the highest-scoring QB on the
// roster, as a drop. See scripts/value-core.mjs.
const lastWeek = Math.max((league.settings?.playoff_week_start ?? 15) + 2, 17);
const [weekStats, weekProj] = await Promise.all([
  Promise.all(Array.from({ length: Math.max(week - 1, 0) }, (_, i) => sleeper.getWeekStats(state.season, i + 1))),
  Promise.all(Array.from({ length: lastWeek - week + 1 }, (_, i) => sleeper.getWeekProjections(state.season, week + i))),
]);
const productionIds = new Set([
  ...allRosteredIds,
  ...Object.values(availableByPosition).flat().map((p) => p.id),
  ...trendingAdds.map((t) => t.player_id),
]);
const r1 = (x) => Math.round(x * 10) / 10;
const production = {};
for (const id of productionIds) {
  const pts = {};
  weekStats.forEach((s, i) => { const line = s?.[id]; if (line?.gp > 0) pts[i + 1] = r1(scoreLine(line, league.scoring_settings)); });
  const proj = {};
  weekProj.forEach((s, i) => { const line = s?.[id]; proj[week + i] = line?.gp > 0 ? r1(scoreLine(line, league.scoring_settings)) : 0; });
  const played = Object.values(pts);
  const last = Object.keys(pts).map(Number).sort((a, b) => a - b).slice(-3).map((w) => pts[w]);
  production[id] = {
    gp: played.length,
    avg: played.length ? r1(played.reduce((a, b) => a + b, 0) / played.length) : null,
    last3: last.length ? r1(last.reduce((a, b) => a + b, 0) / last.length) : null,
    pts,
    proj,
  };
  const use = usageOf(weekStats, id, players[id]?.position);
  if (use) production[id].usage = use;
  // Share of his team's snaps, week by week: lets the matchup estimate tell a
  // starter's games from a backup's cameos (2026-12-13, Richardson).
  const snap = {};
  weekStats.forEach((s, i) => { const l = s?.[id]; if (l?.gp > 0 && l.tm_off_snp > 0) snap[i + 1] = Math.round(((l.off_snp ?? 0) / l.tm_off_snp) * 100) / 100; });
  if (Object.keys(snap).length) production[id].snap = snap;
}

// How much a skill player is actually used, season and last three games:
// share of his team's offensive snaps, targets, carries, and red-zone looks
// (targets + carries inside the 20). Points say what happened; this says
// whether it is likely to keep happening — a tight end on 90% of snaps with
// six targets is a different bet from one on 45% who scored once. It was the
// first thing missing when Ben asked what a close TE call hadn't considered.
function usageOf(weekStats, id, position) {
  if (!['QB', 'RB', 'WR', 'TE'].includes(position)) return null;
  const games = [];
  weekStats.forEach((s) => {
    const l = s?.[id];
    if (!(l?.gp > 0)) return;
    games.push({
      snap: l.tm_off_snp > 0 ? (l.off_snp ?? 0) / l.tm_off_snp : null,
      tgt: l.rec_tgt ?? 0,
      att: l.rush_att ?? 0,
      rz: (l.rec_rz_tgt ?? 0) + (l.rush_rz_att ?? 0),
    });
  });
  if (!games.length) return null;
  const avg = (list, k, scale = 1) => {
    const v = list.map((g) => g[k]).filter((x) => typeof x === 'number');
    return v.length ? r1((v.reduce((a, b) => a + b, 0) / v.length) * scale) : null;
  };
  const summary = (list) => ({ snap_pct: avg(list, 'snap', 100), tgt: avg(list, 'tgt'), att: avg(list, 'att'), rz: avg(list, 'rz') });
  return { season: summary(games), last3: summary(games.slice(-3)) };
}

// What each defense has allowed to each position so far, in league scoring —
// the matchup half of a start/sit call. See defenseAllowed in value-core.mjs.
const defenseVsPosition = defenseAllowed(
  schedule.filter((g) => g.week < week),
  weekStats,
  Object.fromEntries(Object.entries(players).map(([id, p]) => [id, { position: p.position, team: p.team }])),
  league.scoring_settings,
);

// When can a free agent next be added for $0? Read off the league's own log,
// not assumed: every week this season, as soon as the Wednesday run cleared,
// Sleeper reopened the pool first-come-first-serve until kickoff. A $3 bid on
// a kicker the night before that happens buys nothing but a decision made
// without Friday's injury news (2026-10-13).
// The run day comes from the league setting (Sleeper numbers days from
// Monday = 0, so 2 is Wednesday; every completed weekly run this season
// processed Wednesday ~07:04 UTC). Claims that process on other days are
// single players clearing a 2-day drop window, not the weekly run.
function freeAgencyWindow(raw, nowMs, waiverDay) {
  const reopened = raw.some((t) => t.leg === week - 1 && t.type === 'free_agent' && t.status === 'complete' &&
    Object.keys(t.adds ?? {}).length > 0);
  let next = null;
  if (Number.isInteger(waiverDay)) {
    const jsDay = (waiverDay + 1) % 7;
    const d = new Date(nowMs);
    d.setUTCHours(7, 0, 0, 0);
    while (d.getUTCDay() !== jsDay || d.getTime() <= nowMs) d.setUTCDate(d.getUTCDate() + 1);
    next = d.toISOString().slice(0, 10);
  }
  return {
    // true when last week's log shows free-agent adds — the pool reopened
    reopens_after_waiver_run: reopened,
    next_waiver_run: next,
    // a free-agent add has already completed this week: the pool is open now
    open_now: raw.some((t) => t.leg === week && t.type === 'free_agent' && t.status === 'complete'),
  };
}

const snapshot = {
  fetched_at: new Date().toISOString(),
  players_cached_at: playersCachedAt,
  season: state.season,
  season_start_date: state.season_start_date ?? null,
  // True only once a real game has kicked off, per the schedule's game statuses.
  // The old date comparison flipped at 00:00 UTC on season_start_date — the
  // evening BEFORE the opener in US time — which would switch the skills out of
  // pre-season (free-agent) mode while adds were still first-come-first-serve.
  games_have_started: sleeper.kickoffHasHappened(schedule),
  week,
  // Every league rule a recommendation might turn on, read from the API — not
  // a subset. A rule that isn't here is a rule some routine will reconstruct
  // from memory, which is the one thing this project exists to prevent.
  league: buildLeagueBlock(league),

  // Team -> bye week for all 32 NFL teams, so any player's bye is derivable
  // without re-fetching the schedule (and without anyone recalling one).
  byes: Object.fromEntries([...byes.entries()].sort()),
  // This week's kickoff/status/opponent per team, one entry per team with a
  // game this week (see buildGames above for what `kickoff` actually holds).
  games,
  my_roster_id: config.roster_id,
  teams,
  matchup: myMatchup
    ? {
        my_starters: myTeam.starters,
        my_points: myMatchup.points ?? 0,
        opponent: oppTeam
          ? { roster_id: oppTeam.roster_id, owner: oppTeam.owner, starters: oppTeam.starters, points: oppMatchup.points ?? 0 }
          : null,
      }
    : null,
  transactions: transactions.sort((a, b) => (b.at ?? 0) - (a.at ?? 0)),
  // Every transaction this season, oldest first — see transactionHistory.
  transaction_history: transactionHistory,
  trending: { adds: trendResolve(trendingAdds, 'add'), drops: trendResolve(trendingDrops, 'drop') },
  // The free-agent pool by position, best first. This is the candidate list
  // for /waivers — `trending` alone is Sleeper-wide noise, not availability.
  available: availableByPosition,
  // Opponent per remaining week, per NFL team — see buildTeamSchedule.
  team_schedule: teamSchedule,
  // Opponent per week already played, same format.
  team_schedule_played: teamSchedulePlayed,
  // Each NFL team's QBs by depth chart — see buildTeamQbs.
  team_qbs: teamQbs,
  free_agency: freeAgencyWindow(transactionsRaw, Date.now(), league.settings?.waiver_day_of_week),
  // Actual and projected points per player — see where it is built above.
  production,
  // Fantasy points allowed per game by each NFL team to each position this
  // season, league scoring, rank 1 = allows the most — see defenseAllowed.
  // For DEF it is read the other way: what defenses score against that offense.
  defense_vs_position: defenseVsPosition,
};

// CLAUDE.md, docs/LEAGUE.md, docs/ACTIONS.md and the waivers/trade skills all
// say "Tuesday night deadline, Wednesday processing, 2-day clear" as prose,
// not read from the snapshot — Sleeper numbers days from Monday, so
// waiver_day_of_week 2 is Wednesday, and a 2-day clear means a player
// dropped Monday is claimable in that Wednesday run.
// If the commissioner ever changes either setting in Sleeper, every report
// and the dashboard would keep saying "Wednesday" with nothing to catch the
// drift. Kept as one pure function, not inline, so selftest.mjs can pin it
// without running the live sync. This doesn't rearchitect that prose into
// reading the field — it just makes a mismatch loud instead of silent.
function waiverAssumptionWarning(league) {
  if (league.waiver_day_of_week === 2 && league.waiver_clear_days === 2) return null;
  return `WARNING: league waiver settings no longer match what the docs and reports assume ` +
    `(waiver_day_of_week=${league.waiver_day_of_week}, waiver_clear_days=${league.waiver_clear_days}; ` +
    `expected 2 and 2, i.e. Wednesday processing with a 2-day clear). ` +
    `Update CLAUDE.md, docs/LEAGUE.md, docs/ACTIONS.md and the waivers/trade skills before trusting any "by Tuesday" wording.`;
}
const waiverWarning = waiverAssumptionWarning(snapshot.league);
if (waiverWarning) console.error(waiverWarning);

// The forward view, computed here so every routine reads the same numbers:
// what my roster looks like in each week still to come, which slots go empty,
// and which weeks need a plan. Nothing downstream should ever count positions
// or recall a bye by hand. See scripts/outlook.mjs.
snapshot.outlook = buildOutlook(snapshot);

await mkdir(path.join(dataDir, 'league'), { recursive: true });
// Rules drift: the league's settings against docs/league-constants.json (the
// machine-checked copy of what CLAUDE.md and docs/LEAGUE.md say in prose). A
// commissioner changing FAAB, scoring or a roster slot mid-season, or a new
// season's league arriving with different rules, should be seen here on the
// first sync, not discovered from a recommendation that no longer fits.
try {
  const expected = JSON.parse(await readFile(path.join(root, 'docs', 'league-constants.json'), 'utf8'));
  if (String(expected.league_id) !== String(config.league_id)) {
    snapshot.rules_drift = [{ key: 'league_id', was: expected.league_id, now: config.league_id }];
  } else {
    snapshot.rules_drift = diffFacts(expected.facts, leagueFacts(snapshot.league));
  }
} catch {
  snapshot.rules_drift = null; // no baseline yet — node scripts/new-season.mjs --season <year> --write creates one
}
// The playoff bracket (who can meet whom), read by the forecast's title odds.
snapshot.playoff_bracket = bracket?.length ? bracket : null;

// The forecast (docs/MODEL.md): every player's expected points for every remaining
// week, on the model that sets the lineup. value-core's weekPoints reads it, so the
// card's checks, waiver math, blocking and trades all use the same numbers. If it
// can't be built (a data source down), everything falls back to Sleeper's projection
// and the sync says so — loudly, because the reports should say it too.
try {
  const { prepare, forecastTable } = await import('./forecast-run.mjs');
  const ctx = await prepare({ root, snapshot, config });
  snapshot.forecast = { generated_at: new Date().toISOString(), week, weeks: forecastTable(ctx) };
} catch (e) {
  snapshot.forecast = null;
  console.error(`FORECAST UNAVAILABLE (${e.message}) — numbers fall back to Sleeper's raw projection.`);
}

// Projection log: Sleeper's projections as they stood at this sync, so the gap between
// an early-week and a Sunday projection can be measured later (docs/MODEL.md, "Timing").
// Written under history/, which publish-report.mjs commits with the next report.
try {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const log = { fetched_at: snapshot.fetched_at, week, weeks: {} };
  for (const w of [week, week + 1, week + 2]) {
    log.weeks[w] = {};
    for (const [id, p] of Object.entries(production)) if (p.proj?.[w] > 0) log.weeks[w][id] = p.proj[w];
  }
  const dir = path.join(root, 'history', 'projections', String(state.season), `w${week}`);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, `${stamp}.json`), JSON.stringify(log));
} catch (e) {
  console.error(`projection log not written: ${e.message}`);
}
await writeFile(path.join(dataDir, 'league', 'snapshot.json'), JSON.stringify(snapshot, null, 2));

// Human-readable summary
const byeWeek = (p) => (p?.bye_week ? `, bye W${p.bye_week}` : '');
const slot = (positions, list) => positions.map((pos, i) => `  ${pos.padEnd(11)} ${list[i] ? `${list[i].name} (${list[i].position ?? '?'} ${list[i].team ?? '-'}${byeWeek(list[i])})` : '—'}`);
const startingSlots = (league.roster_positions ?? []).filter((p) => p !== 'BN');

console.log(`# ${league.name} — Week ${week} (${state.season})`);
console.log(`Me: ${myTeam.owner} (roster ${myTeam.roster_id}) ${myTeam.record}, FAAB $${myTeam.faab_remaining}`);
console.log(`\nMy starters:`);
console.log(slot(startingSlots, myTeam.starters).join('\n'));
if (oppTeam) {
  console.log(`\nOpponent: ${oppTeam.owner} (${oppTeam.record})`);
  console.log(slot(startingSlots, oppTeam.starters).join('\n'));
} else {
  console.log(`\nNo matchup this week (bye or not scheduled).`);
}
// A rostered player on a real team with no bye resolved means byeWeeks() gave
// up on that team (see its warning) — never let that pass as a quiet null.
const noBye = new Set();
for (const t of teams) {
  for (const p of [...t.starters, ...t.bench, ...t.reserve].filter(Boolean)) {
    if (p.team && p.bye_week == null && scheduleTeams.has(p.team)) noBye.add(p.team);
  }
}
for (const team of [...noBye].sort()) console.log(`WARNING: no bye week resolved for ${team} — rostered ${team} players carry bye_week null; check the schedule before trusting any bye plan.`);
const hurt = [...myTeam.starters, ...myTeam.bench, ...myTeam.reserve].filter((p) => p?.injury_status);
if (hurt.length) {
  console.log(`\nInjury flags on my roster:`);
  for (const p of hurt) console.log(`  ${p.name} (${p.position}) — ${p.injury_status}`);
}
// The forward view: roster shape now, then every week still to come. Past
// weeks are not printed — nothing can be done about them, and a bye that has
// already passed reads as a problem when it isn't one.
const shape = snapshot.outlook.roster_shape;
console.log(`\nRoster shape: ${Object.entries(shape.active_by_position).map(([pos, n]) => `${n} ${pos}`).join(', ')} active${shape.ir_used ? `, ${shape.ir_used} on IR` : ''}`);
console.log(`  Bench ${shape.bench_slots - shape.bench_open}/${shape.bench_slots} used, IR ${shape.ir_used}/${shape.ir_slots} used.${shape.thin_positions.length ? ` No cover at: ${shape.thin_positions.join(', ')}.` : ''}`);
console.log(`\nWeeks ${snapshot.outlook.from_week}-${snapshot.outlook.through_week} (playoffs W${snapshot.outlook.playoff_weeks[0]}-W${snapshot.outlook.playoff_weeks.at(-1)}, trade deadline W${snapshot.outlook.trade_deadline_week}):`);
for (const w of snapshot.outlook.weeks) {
  const bits = [];
  if (w.byes) bits.push(`bye: ${w.byes.map((p) => `${p.name} (${p.pos})`).join(', ')}`);
  if (w.empty_slots) bits.push(`CANNOT FILL ${w.empty_slots.join(', ')}`);
  if (w.empty_slots_if_injured_stay_out) bits.push(`${w.empty_slots_if_injured_stay_out.join(', ')} empty unless ${w.injured_counted.map((p) => p.name).join('/')} is back`);
  if (bits.length) console.log(`  W${String(w.week).padEnd(2)}${w.playoffs ? '*' : ' '} ${bits.join(' · ')}`);
}
console.log(snapshot.outlook.crunch_weeks.length
  ? `  Crunch weeks: ${snapshot.outlook.crunch_weeks.map((w) => `W${w}`).join(', ')} (* = fantasy playoffs)`
  : `  No crunch weeks ahead.`);
// Forward-aware, not forward-planning: the outlook says which slots go empty
// and this says who is sitting there to fix it. The call itself is /waivers'.
const holes = new Map();
for (const w of snapshot.outlook.weeks) {
  for (const slot of w.empty_slots ?? []) {
    if (!holes.has(slot)) holes.set(slot, []);
    holes.get(slot).push(w.week);
  }
}
if (holes.size) {
  console.log(`\nFree agents who cover the slots above:`);
  for (const [slot, weeks] of holes) {
    const pool = (snapshot.available[slot] ?? []).filter((p) => !weeks.includes(p.bye_week)).slice(0, 4);
    console.log(`  ${slot} (needed W${weeks.join(', W')}): ${pool.length ? pool.map((p) => `${p.name} (${p.team})`).join(', ') : 'nobody unrostered covers it'}`);
  }
}

const freeAdds = snapshot.trending.adds.filter((t) => !t.rostered_in_league).slice(0, 10);
console.log(`\nTop trending adds NOT rostered in this league:`);
for (const t of freeAdds) console.log(`  ${t.name} (${t.position ?? '?'} ${t.team ?? '-'}) +${t.add_count} adds, net ${t.net_adds >= 0 ? '+' : ''}${t.net_adds}`);
console.log(`\nSnapshot written to data/league/snapshot.json`);

// The data is fresh; the advice may not be. The routines publish to main, so a
// checkout that hasn't pulled is answering without the newest lineup or trade
// call — on 2026-10-29 a chat session two commits behind contradicted the
// published lineup report twice. Best-effort: no git or no network says so
// and moves on rather than failing the sync.
try {
  const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  git('fetch', '--quiet', 'origin', 'main');
  const missing = git('diff', '--name-only', '--diff-filter=AM', 'HEAD...origin/main', '--', 'reports/').split('\n').filter((f) => f.endsWith('.md'));
  if (missing.length) {
    console.log(`\n!! STALE REPORTS: main has ${missing.length} report(s) this checkout does not — ${missing.map((f) => path.basename(f)).join(', ')}.`);
    console.log('!! Pull them (git pull --ff-only origin main, or read them with git show origin/main:<file>) before advising: they may already have made this call.');
  }
} catch {
  console.log('\n(Could not compare reports with origin/main — make sure the newest reports are read before advising.)');
}

if (snapshot.rules_drift?.length) {
  console.log('\nLEAGUE RULES CHANGED since docs/league-constants.json — the prose in CLAUDE.md, docs/LEAGUE.md and the skills may be wrong:');
  for (const line of snapshot.rules_drift.some((d) => d.key === 'league_id') ? [`league_id: ${snapshot.rules_drift[0].was} -> ${snapshot.rules_drift[0].now} (a different league than the baseline — run node scripts/new-season.mjs)`] : describeDiff(snapshot.rules_drift)) console.log(`  - ${line}`);
  console.log('  Read snapshot.league for the truth; once the docs are corrected, node scripts/new-season.mjs --season <year> --write refreshes the baseline.');
}
