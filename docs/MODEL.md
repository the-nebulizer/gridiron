# The forecast model — what it is and why

`node scripts/forecast.mjs` sets the lineup. This page is the evidence for it, so a future
session can check it instead of re-arguing it. Built 2026-12-15 at Ben's request: "one model
for each scenario… based on the results of all this backtesting."

## The model

1. **Expected points per player:** Sleeper's weekly projection, corrected by two things,
   refitted every week on every game before it (this season and last):
   - the betting line's **implied team total** for his team (from the spread and over/under),
   - his **usage** — targets, carries, red-zone looks, pass attempts — turned into the points
     that usage normally produces, weighted toward recent games in his usual role.
2. **Range:** the spread grows with the expected score (per position, `a + b × expected`).
3. **Players who move together:** same-game correlations measured from two seasons — a QB
   with his own receivers (+0.30) and tight end (+0.24), the two quarterbacks in one game
   (+0.23), a defense against the offense it faces (−0.41 vs that QB, −0.23 vs its backs).
4. **Lineup:** the one with the highest probability of beating this week's opponent's best
   lineup. That one rule covers every scenario — favored, underdog, must-win, median week —
   because win probability already leans safe when ahead and bold when behind.

## How it was chosen

Walk-forward: every prediction for week W used only games before W. Two seasons (2025
weeks 5–17, 2026 weeks 5–14), ~4,000 starter-level player-weeks, plus 240 real head-to-head
games in this league (2025 and 2026, weeks 5–14) where each approach set the lineup from that
team's actual roster and was scored on what those players actually scored.

**Player level — how often each method picks the right one of two players at a position
whose projections are within 3 points (the calls that matter):**

| Method | QB | RB | WR | TE | K | DEF |
|---|---|---|---|---|---|---|
| Sleeper projection | 54.9 | 56.5 | 57.6 | 57.5 | 53.2 | 57.9 |
| Season average / last 3 / recent form | 51.8 | 53.8 | 53.2 | 54.6 | 53.8 | 50.1 |
| Projection × what the defense allows | 53.8 | 54.4 | 56.5 | 55.6 | 54.3 | 56.8 |
| Old blend (`estimate.mjs`) | 53.8 | 55.0 | 55.6 | 56.8 | 54.5 | 54.8 |
| **Projection + betting line + usage (chosen)** | **56.0** | **57.3** | 57.4 | **58.1** | 53.3 | **58.4** |
| Everything (also form, matchup, home, roof, rest) | 55.8 | 56.5 | 56.9 | 56.7 | 52.1 | 57.5 |

- Recent form and defense-vs-position **add nothing** once the projection is known; a
  regression of the projection's miss on them gives slopes near zero or negative. Sleeper
  already prices the matchup in; adding it again double-counts.
- Throwing in every signal fits the past and predicts worse (overfitting).
- **Kickers are close to a coin flip** under every method (best ~54%). What a defense allows
  kickers has no signal (t = 0.2). The kicker projection itself is weak.

**Lineup level — 240 real games:** the chosen model and the raw projection set nearly the same
lineups (they differ in 67 of 240) and score the same within noise (+0.12 points a game,
standard error 0.29). The old blend scored 0.43 a game *less*. Perfect hindsight would have
scored about 14 more a game than any model — that gap is luck no data here can see.

**Scenarios — favored vs underdog, safe vs bold:** choosing the lineup to maximize win
probability instead of expected points changed 1 lineup in 240; always leaning safe changed
12, always leaning bold 2, with no difference in results. High scorers also swing the most,
so variance-seeking almost never flips a pick. One model serves every scenario: win
probability, which equals "most expected points" except on near-ties.

**Win probability calibration:** the raw number was overconfident (games called 65% were won
58%). Widening the spread by 1.6× (`WIN_SPREAD_FACTOR`) gave the best fit to real results.
Even calibrated, a single fantasy game is close to a coin flip unless the gap is large.

## What the backtest could not test

- **Timing.** Sleeper's archived projections for past weeks are the final pre-game numbers
  (they already reflect inactives). A Tuesday or Thursday projection is less informed, so
  decide close calls as late as possible. Saving projections at each sync would let the
  early-week gap be measured.
- **Injury tags** (Questionable etc.) — Sleeper keeps no history of them.
- **Weather** — wind and temperature are missing for most games in the line data.
- **Other projection sources** — averaging several usually helps; no history available.

## Re-running it

`research/2026-12-15-backtest/` holds the scripts. With `BT_DIR` pointing at an empty folder:
`fetch-2026.mjs` and `fetch-2025.mjs` pull the data, `data.mjs` builds the table, then
`points.mjs` (player level), `variance.mjs` (spread and correlations) and `policy.mjs`
(real games and scenarios). Re-run each off-season, and when a new signal is proposed: it
goes into the model only if it beats the current one out of sample.
