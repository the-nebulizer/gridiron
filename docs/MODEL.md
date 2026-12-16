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

## Roster moves: one objective for adds, drops, trades and blocks

Added 2026-12-16 (Ben: "the best possible model for picking winning rosters each week,
including trades, waivers and free agents"). Every sync now stores the forecast for every
player for every remaining week (`snapshot.forecast`), so every number in the system —
the drop table, the add/drop math, blocking, the trade checks and the card's refusals —
reads the same model through `weekPoints`. Sleeper's raw projection is the fallback and
the second opinion on trades.

`scripts/forecast.mjs` judges every move on one number:

- **Regular season:** expected wins over the remaining regular weeks — the head-to-head game
  against the scheduled opponent plus the median game, each from the win probability above.
- **Playoffs:** **title odds** — the chance of winning every remaining playoff game. This
  week's opponent is known; later rounds use every team that can still reach my side of the
  bracket, equally weighted (`bracketPath` in `scripts/forecast-run.mjs`).

Each mode answers one question on that number: `--waivers` (every free agent who raises it,
with his best drop), `--add` (every way to make room for one player), `--trade` (both sides,
week by week), `--block` (what each free agent would cost me in each rival's hands — the
rival's best drop assumed).

What it does **not** value, so the report must: **insurance** (a backup who only plays if a
starter is hurt scores nothing in a forecast that assumes everyone plays — `value.mjs` still
prints cover value); **keeper value** past this season; the partner's willingness in a trade
(their side is shown as expected points by week, not as their odds). Rival lineups are assumed
to be their best by the same model. Moves worth under about half a point of title odds are
noise.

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

## Backtest of everything in use (2026-12-16)

`research/2026-12-16-active-models/run.mjs` runs the shipped code — not the research copy —
walk-forward over 2025 weeks 5–17 and 2026 weeks 5–14, and 240 real games in this league.
Full output: `research/2026-12-16-active-models/results.txt`.

| Model in use | Result |
|---|---|
| Expected points | Beats Sleeper's projection on error at QB, RB, WR, K; close calls right 56.3% vs 54.9% at QB, 57.1% vs 56.5% at RB, level at WR, TE, K, DEF |
| Ranges | 47% of scores land in the middle-half range (target 50), 82% in the middle 80% (target 80) — honest |
| Lineup to win | +0.25 points a game over Sleeper's projection (noise level, se 0.29); **+2.55 a game over what managers actually started** (se 0.56) |
| Win probability | Calibrated: games it called 35% were won 38%, 50% → 52%, 65% → 68%. Brier 0.238 against a coin flip's 0.250 |
| Free-agent pickups | Chosen on the forecast alone: predicted +2.34, gained +1.15 (helped 56%). Chosen on Sleeper alone: +1.52. **Chosen on the average of the two: +1.73, helped 63%** — now the rule for scoring a free agent (`_candidate` in `forecast-run.mjs`) |
| Blocking | The pickup a rival's model says helps them most gains them about half what it predicts on average; above 4 predicted points it is about right (+4.8) |
| Trades | Three completed trades this season — too few to test. The trade check uses the week-by-week numbers above |

Two rules follow. **A predicted gain from a pickup is optimistic**: across all adds it came in
at half to three-quarters of the prediction, because the best of many noisy estimates is the
luckiest one; quote it that way. And **the lineup keeps the forecast alone** — the blend added
nothing there (−0.07 a game against Sleeper's projection).

## Projection log

Every sync writes Sleeper's projections for this week and the next two to
`history/projections/<season>/w<week>/<time>.json`, and every published report carries them
to `main`. After a few weeks this measures how much more accurate a Sunday projection is
than a Tuesday one — the gap the backtest could not see.

## Fixes since

- 2026-12-16: a week whose betting line isn't posted yet read as a team total of 0, halving
  every Week 17 forecast. A missing line is now missing (the projection stands alone).

## Re-running it

`research/2026-12-15-backtest/` holds the scripts. With `BT_DIR` pointing at an empty folder:
`fetch-2026.mjs` and `fetch-2025.mjs` pull the data, `data.mjs` builds the table, then
`points.mjs` (player level), `variance.mjs` (spread and correlations) and `policy.mjs`
(real games and scenarios). Re-run each off-season, and when a new signal is proposed: it
goes into the model only if it beats the current one out of sample.
