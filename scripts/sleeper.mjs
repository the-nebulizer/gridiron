// Thin client for the Sleeper public read-only API (no auth, no keys).
import { stat, readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

const BASE = 'https://api.sleeper.app/v1';
const HOST = 'https://api.sleeper.app';

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Sleeper API ${res.status} for ${url}`);
  return res.json();
}

const get = (p) => fetchJson(`${BASE}${p}`);

export const getState = () => get('/state/nfl');
export const getLeague = (leagueId) => get(`/league/${leagueId}`);
// A user's leagues for one season — how a new season's league is found (new-season.mjs).
export const getUserLeagues = (userId, season, sport = 'nfl') => get(`/user/${userId}/leagues/${sport}/${season}`);
export const getRosters = (leagueId) => get(`/league/${leagueId}/rosters`);
export const getUsers = (leagueId) => get(`/league/${leagueId}/users`);
export const getWinnersBracket = (leagueId) => get(`/league/${leagueId}/winners_bracket`);

// In playoff weeks Sleeper's matchups endpoint keeps returning the regular-season
// schedule's pairings, not the bracket (2026-12-15: it paired Ben with GehrmannJake;
// the bracket had him against elembach). The opponent comes from the bracket round
// for that week. null when the round's teams aren't set yet or I have no game.
export function bracketOpponent(bracket, round, rosterId) {
  const m = (bracket ?? []).find((g) => g.r === round && (g.t1 === rosterId || g.t2 === rosterId));
  if (!m) return null;
  const opp = m.t1 === rosterId ? m.t2 : m.t1;
  return typeof opp === 'number' ? opp : null;
}

export const getMatchups = (leagueId, week) => get(`/league/${leagueId}/matchups/${week}`);
export const getTransactions = (leagueId, week) => get(`/league/${leagueId}/transactions/${week}`);
// Ask for 200 (Sleeper actually caps at 100): a player outside the list reads
// as "nobody is adding him", which is a claim, and at limit=50 it was false
// for real waiver targets.
export const getTrending = (type) => get(`/players/nfl/trending/${type}?lookback_hours=48&limit=200`);

// Weekly stat lines and projections, keyed by player id (team code for a
// defense). Raw stat lines, not points: scoring them with the league's own
// settings (value-core.mjs scoreLine) reproduces Sleeper's credited points
// exactly, where the precomputed pts_half_ppr would miss 6-point pass TDs.
export const getWeekStats = (season, week) => get(`/stats/nfl/regular/${season}/${week}`);
export const getWeekProjections = (season, week) => get(`/projections/nfl/regular/${season}/${week}`);

// Season schedule: one entry per game ({week, date, home, away, status}).
// NOT under /v1 — this is the path Sleeper's own clients use. It is the only
// source of bye weeks: the players dump carries no bye field at all.
export const getSchedule = (season, seasonType = 'regular') =>
  fetchJson(`${HOST}/schedule/nfl/${seasonType}/${season}`);

// Team -> bye week, derived from the schedule (the week a team has no game).
export function byeWeeks(schedule) {
  const weeks = [...new Set(schedule.map((g) => g.week))].sort((a, b) => a - b);
  const played = new Map();
  for (const g of schedule) {
    for (const team of [g.home, g.away]) {
      if (!played.has(team)) played.set(team, new Set());
      // A canceled game is a week with no game, whatever the schedule once said.
      if (g.status !== 'canceled') played.get(team).add(g.week);
    }
  }
  const byes = new Map();
  for (const [team, weeksPlayed] of played) {
    const bye = weeks.filter((w) => !weeksPlayed.has(w));
    // A single missed week is a bye. Anything else is a schedule we don't
    // understand (canceled game, partial dump) — say so and record nothing,
    // rather than let a wrong bye ride into a lineup call unnoticed.
    if (bye.length === 1) byes.set(team, bye[0]);
    else console.warn(`WARNING: ${team} has ${bye.length} weeks with no game (${bye.join(', ') || 'none'}) — bye week unknown, not guessing.`);
  }
  return byes;
}

// Kickoff has happened once any game has moved off pre_game. Comparing today's
// date to season_start_date flips a day early (it parses as UTC midnight).
export const kickoffHasHappened = (schedule) =>
  schedule.some((g) => g.status && g.status !== 'pre_game' && g.status !== 'canceled');

// ~5MB dump; Sleeper asks clients to fetch it at most once per day.
export async function getPlayers(cacheFile) {
  try {
    const s = await stat(cacheFile);
    if (Date.now() - s.mtimeMs < 24 * 60 * 60 * 1000) {
      return JSON.parse(await readFile(cacheFile, 'utf8'));
    }
  } catch {
    // no cache yet
  }
  const players = await get('/players/nfl');
  await mkdir(path.dirname(cacheFile), { recursive: true });
  await writeFile(cacheFile, JSON.stringify(players));
  return players;
}
