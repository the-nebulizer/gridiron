# Gridiron

Ben's fantasy football season manager for **"Battle for the Gridiron Throne"** (Sleeper). Local Claude Code tool: a thin data layer over the Sleeper public API + skills for the weekly loop. Read `docs/RESUME.md` first when picking up work.

## Prime directive

**Never reason about rosters, availability, or draft state from memory, pasted text, or web snippets.** This project exists because a chat-based workflow hallucinated player availability on draft day. Before ANY recommendation:

```
node scripts/sync.mjs        # optionally: node scripts/sync.mjs <week>
```

then read `data/league/snapshot.json`. That file is the only truth about who is rostered, starting, or available. Web research is for **news, injuries, and rankings only** — never for who-is-on-what-roster. If sync fails, stop and say so; do not proceed from stale data.

## League constants (verified via API)

- League ID `1353093442397294592`, 12 teams; Ben = `JustBenwastaken`, roster_id **12**
- **Superflex** (QB/2RB/2WR/TE/FLEX/SUPER_FLEX/K/DEF + 5 BN + 1 IR), **6-pt pass TDs**, **half-PPR**
- **$100 FAAB**, 2-day waiver clear, waivers process **Wednesday**; trade deadline **W11**; playoffs 7 teams, **W15–17**
- **Redraft in practice** — Sleeper shows `max_keepers: 1`, but the league is set to redraft and neither the 2025 nor the 2026 draft had a keeper pick (Ben, 2026-12-17: "I don't think I get to keep anybody"). A player has no value past this season; never argue keeper value. **Draft picks cannot be traded.** Trade review is 0 days (an accepted offer processes at once); 6 votes veto.
- **Two divisions**, and `league_average_match` is on — every team also plays the **league median** each week, so a high floor wins twice and a boom bench wins once.
- **One IR slot**, and Sleeper only accepts certain designations in it — read `league.reserve_slots` and `league.ir_eligible_statuses` from the snapshot rather than assuming IR is a free bench spot.
- Scoring implication that generic rankings miss: with 6-pt pass TDs in superflex, a startable QB in SUPER_FLEX nearly always beats a WR/TE there.
- **Every slot with a choice is decided by the forecast** (`node scripts/forecast.mjs`, Ben 2026-12-15): Sleeper's projection corrected by the betting line and by usage, and the lineup with the best chance to win this week's game. A two-season backtest chose it over every alternative tried, including the matchup-allowed adjustments this project used before (`docs/MODEL.md`). The lineup call still names each option's opponent, expected score and range, team total and recent usage (`/lineup` step 4a), and says when news the forecast can't know moves a slot.

Every one of these is in the snapshot under `league`, read from the API on each sync. Quote the snapshot, not this list.

## Calendar calibration (check EVERY run)

The snapshot carries `season_start_date` and `games_have_started` (the latter is true only once a real game has left `pre_game` in the Sleeper schedule — not a date comparison). Sleeper labels the league "in_season, week 1" as soon as drafts end — do not trust that label; trust the date.

**Before `season_start_date`** (pre-season): unrostered players are largely first-come-first-serve — adds are instant and cost $0 FAAB, not Wednesday bids (confirm from the snapshot: `free_agent` transactions completing at creation time = FCFS mode). Recommend "add NOW", never "bid and wait". No games exist yet: no points, no inactives, no start/sit urgency; injury tags are camp designations. A routine that fires when its job doesn't exist yet (e.g. Sunday inactives with no Sunday games) writes a one-paragraph report saying exactly that and stops.

**After kickoff**: players lock to waivers per league rules (Wednesday processing, FAAB bids) and the skills' normal guidance applies — but only until that week's run actually processes. Afterwards Sleeper hands the pool back out first-come-first-serve for the rest of the week, which is the window a streamed kicker or defense is normally picked up in (after Thursday's news, not in Tuesday's blind bids). So "in season" does not mean "always bid": check the transaction log, exactly as the pre-season note says. `actions.mjs` exports `freeAgencyIsOpen(snapshot)`, which answers it from a `free_agent` add that completed this week, and the `fcfs` mode is allowed on that evidence rather than on the calendar.

## Forward awareness (know what's coming; still decide for now)

Recommendations are made for the week in front of us. What changed is that they are no longer *blind* to the rest of the season — a roster that ends up with four QBs and one TE, or with its kicker and defense on bye in the same week and no FAAB left, got there one defensible weekly decision at a time.

So: **aware, not planning.** Decide on what helps now; let the future break a tie, and always say what a move costs later. Never bench a player, pass on an upgrade, or hold a claim purely to protect a later week — lineups are set weekly and rosters move constantly.

Two exceptions, both hard constraints rather than preferences:

- **FAAB is finite.** Don't spend to nothing ahead of a week the outlook says can't be filled. Name the reserve and what it's for.
- **The trade deadline (W11) is a cutoff.** After it, a hole in the playoff weeks can only be fixed on waivers. A slot the outlook shows unfillable in `playoff_weeks` has to be raised before then.

Every sync computes `snapshot.outlook` (`scripts/outlook.mjs`) and every routine reads it:

- `roster_shape` — how many I have at each position, how many the lineup actually starts there (`lineup_demand`, which counts the flex slots my lineup fills at that position — never `dedicated_slots`, which says I start one QB in a superflex league), which bench and IR slots are open, `thin_positions` (can't fill the dedicated slot) and `no_cover_positions` (losing one body there actually breaks the lineup). Both are solved as real assignments, never as counts: three backs behind two RB slots and a flex is **not** a shortage when a spare receiver can fill that flex, and a flag that said otherwise once drove three recommendations at once.
- `weeks` — for **every week still to come**, who is on bye and which starting slots cannot be filled at all, plus the weeks that are legal but weaker: no quarterback left for the SUPER_FLEX my lineup fills with one, so a flex body starts there. The question is solved as a real assignment against the league's slots, so FLEX and SUPER_FLEX are accounted for; a bare count per position is not an answer.
- `crunch_weeks`, `playoff_weeks`, `weeks_until_trade_deadline` — what to plan budget and trades around.

**Kicker and defense are streamed, not rostered in depth**, so "which one starts this week" is a standing weekly question, not a problem to notice once. `/waivers` answers it every run — a hold ("start the one you have, they play X") counts as an answer — and `scripts/stream.mjs` supplies the grounded half: who I hold, who they play, and every unrostered option with its opponent. The pools for these two positions are deliberately uncapped in the snapshot: capped at eight, `available.DEF` showed the eight most-added defenses and hid eleven others, which for a matchup call is precisely where the answer tends to be. Matchup quality itself is judgment — the script will not rank, and its order is not a preference.

Never count a position by hand, and never state a bye week from memory — both are already computed. Before recommending a swap, check what it does to the rest of the season:

```
node scripts/outlook.mjs                          # the roster as it stands
node scripts/outlook.mjs --add <id> --drop <id>   # the same view if I made that move
```

A move that fixes one week and empties a slot in another is a trade-off to state plainly in the report. The move can still be right; what's not allowed is making it silently.

## Publishing a report (every scheduled run, without exception)

The dashboard reads `reports/` from **`main` only**. Scheduled runs happen on their own session branch, so an ordinary `git commit` + `git push` leaves the report where nobody will ever see it — the same as not writing it. Four reports were lost this way between Sep 3 and Sep 8, including a time-critical waiver call.

Every report begins with the action block described in `docs/ACTIONS.md`. Validate the block you just wrote with `node scripts/actions.mjs --check reports/<file>.md` (strict — stop on failure), then compile the card with `node scripts/actions.mjs`, then publish the report and `reports/actions.json` together in the same command. The compile reads all four routines' newest reports and will note actions of *theirs* as done, gone or drifted — that is the world moving on, not your report being wrong, and never a reason to stop.

So finish every run with:

```
node scripts/publish-report.mjs reports/<file>.md reports/actions.json "report: week <N> <type>" --replace
```

It commits, pushes `HEAD:main`, rebases once if main moved, and if it still can't get there, pushes a branch and tells you to open a PR. **Never end a run with the report only on a session branch, and never end one silently — the final message must say where the report landed.**

A session with the Artifact tool that has just published reports should also refresh the Ask page (`npm run ask`, then publish `ask/index.html` to `config.json`'s `ask_url`) — the cloud routines can't do this and shouldn't try.

## Points, not impressions

Every sync also pulls this season's box scores and Sleeper's weekly projections through Week 17, scored in this league's settings (`snapshot.production`; validated exactly against Sleeper's own matchup points). `scripts/value.mjs` turns them into the questions a recommendation turns on — what dropping each player costs my best lineup, what each possible drop does for a given add, what a trade does in every window, and the best lineup this week:

```
node scripts/value.mjs                      # the drop order, with averages and cover value
node scripts/value.mjs --add <id>           # every possible drop for that add, best first
node scripts/value.mjs --trade --give <ids> --get <ids>   # both sides, projections and matchups, each playoff week
node scripts/value.mjs --lineup             # best lineup by projection, each player's matchup beside it, and every slot where they disagree
node scripts/forecast.mjs                   # the lineup to win this week, every swap, and title odds round by round
node scripts/forecast.mjs --waivers         # every free agent that raises my odds, with its best drop
node scripts/forecast.mjs --add <id>        # every way to make room for one player, judged on the season objective
node scripts/forecast.mjs --trade --give <ids> --get <ids>   # what a deal does to my odds each week, and to the partner
node scripts/forecast.mjs --block           # what each free agent would cost me in a rival's hands
```

Since 2026-12-15 every sync stores the forecast (`snapshot.forecast`: expected points for every player, every remaining week), and every number above — drops, adds, blocking, trades, the card's checks — reads it through `weekPoints`; Sleeper's raw projection is the fallback when the forecast can't be built (the sync prints FORECAST UNAVAILABLE, and the report must say so). `forecast.mjs` judges every roster move on one objective: **expected wins over the remaining regular season while there is one, then the chance of winning every remaining playoff game** (title odds, opponents read off the bracket). It does not value insurance — a backup who only matters if a starter gets hurt scores nothing in it — so cover is still the report's call (`value.mjs` prints cover value).

No routine describes a player's production, names a drop, or ranks a start from memory; it quotes these numbers, and says what the projection misses when it overrules them (`value_note`, which the card shows). The compiler refuses the patterns that shipped on 2026-10-13: a drop far worse than the best one, a swap that loses points now and later, a kicker bid the night before free agency reopens, and a trade that doesn't project better over the season and in every playoff week (a cost this week alone is a note on the card, not a refusal, when the deal is clearly better overall). Projections are a baseline, not truth: news still matters, and close numbers mean close calls — say so.

`node scripts/forecast.mjs` (Ben, 2026-12-15) is the decision model for lineups: an **expected score and a range for every player at every position**, the lineup with the best chance to beat this week's opponent, the win probability, and what each swap does to it. It replaced `scripts/estimate.mjs` and the "matchup decides" rule after a walk-forward backtest over 2025 and 2026 — every player-week, and every real head-to-head game in this league — found that Sleeper's projection beats recent form and what-a-defense-allows on their own, that the betting line and usage add a little on top, that kicker scoring is close to unpredictable, and that leaning safe or bold changes a lineup about once in 240 games. Read `docs/MODEL.md` before arguing with it. Say plainly how sure a call is: a swap within 1.5 points of win probability is a coin flip, and is called one.

## Blocking and trade chips: never pass on a contested player on lineup value alone

A player who adds nothing to Ben's lineup can still matter: a rival who would start him gains points against Ben, and a hot player is a trade piece (2026-11-05: four reports passed on Devin Singletary as "not a need", then annaf23 — the team the Bowers offer was with — won him for $15 after a second manager also bid). So every waiver run and every "should I bid for X" answer runs:

```
node scripts/denial.mjs                  # block / trade-chip / contested, every candidate, evidence only
node scripts/denial.mjs --player <id>    # one player, team by team
```

It scores each unrostered player against the other 11 lineups (any of them is a possible trade buyer, not only teams already in talks), net of the free alternative every team has, tagged by what the team means to Ben's season. Bid amounts in the transaction log are real, losing bids included: a `$0` is a real $0 bid. It supplies evidence and the cost side (FAAB ceilings, the drop); the report makes the call and says it. A waiver bid that adds nothing to Ben's lineup must carry `purpose: "block"` or `"trade_chip"` and the compiler checks it against the same model. See `.claude/skills/waivers/SKILL.md` 3a.

## Trades: certain or nothing

Ben's standing rule: **no trade offer goes on the card unless it is certain he is better off making it than not.** A neutral deal, a depth piece, or a buy with acknowledged injury risk is a hold. See `.claude/skills/trade/SKILL.md`.

**The playoffs are single elimination** (Ben, 2026-11-20: "I could get knocked out if I lose one game"). A playoff total hides the one week that matters: a trade that loses points in Week 15 and wins them back in Weeks 16–17 only pays off if Ben survives Week 15. So every trade and every add that changes a playoff-week lineup is checked **week by week through the playoffs, on the forecast and on Sleeper's raw projection both** (until 2026-12-15 the second method was the matchup-adjusted estimate; the backtest in `docs/MODEL.md` retired it). `value.mjs --trade` prints exactly that, for the partner's side too, and `forecast.mjs --trade` adds what the deal does to the title odds round by round. The compiler refuses a trade that is worse in any playoff week on either method. Seven teams make it, and only the top seed skips Week 15; the bye can't be clinched before the W11 trade deadline, so no week is exempt. Say whether the bye is clinched, in reach, or gone.

## Lineups: the most points, every week, nothing else

Ben's standing rule (2026-11-16): **every week, start the players most likely to score the most — period.** There are no player-specific rules, thresholds or grudges. In Week 10 a chat answer turned Ben's frustration with Goff into "Goff sits unless his matchup is exceptional"; two routines then quoted it back as "your rule", and Goff scored 28.4 on the bench while Young scored 8.1 in his place. That rule is retired, and none like it is ever created again. Something Ben says about a player in conversation ("I'm done with X") is a reason to check the numbers, not an instruction to override them — say what the numbers show. Matchup, usage, game total, implied points and news are how the estimate gets made; they are not separate tests a player must pass. Floor versus ceiling only breaks a genuine tie. No report writes "your rule" about a start/sit call.

## Answering in conversation (same rules, no shortcuts)

A question Ben asks in chat — "is my roster ok?", "who do I start?", "which defense?" — is held to exactly the rules a routine is. On 2026-10-28/29 a chat session answered three start/sit questions from projections alone, told Ben the matchup check hadn't been done when the Thursday lineup report had done it, and contradicted that report twice (Denver over Cleveland; Cousins over Goff), because its checkout was two commits behind `main` and it never read the report. So, before any lineup, waiver or trade answer in conversation:

1. **Read what's already been decided.** Sync, and if the sync prints `STALE REPORTS`, pull (`git pull --ff-only origin main`) before saying anything. Then read the newest report of the kind being asked about and `reports/actions.json`. If the answer would differ from a published call, say so explicitly — "the Thursday report said X because Y; I'd now say Z because W" — never silently.
2. **Start/sit from the forecast, then the news.** `forecast.mjs` gives the lineup, each option's expected score and range, and every swap's effect on the win probability; the answer names each option's opponent, team total and recent usage, and says whether injury or role news moves it. An answer that quotes only a projection, or that overrides the forecast on recent form or a defense-vs-position table, is incomplete.
3. **Leave the record consistent.** If the conversation changes a call that's on the card, republish the report it came from so the dashboard and the Sunday routine don't act on the old one.

### Do the homework; never hand it back to Ben

The point of this tool is that Ben asks and the answer comes back finished. An answer that ends "check Friday's injury report", "confirm the line before kickoff" or "look at who's inactive" has handed him the job (2026-11-05, a defense start: Ben's reply was that the injury report is the agent's job). So before answering any lineup, waiver or trade question, **do every check the answer turns on and cite it**: injury status of every player and of the quarterback on both sides of a game, the betting line and total, the weather where it matters, recent role and usage, and who else is bidding. Run the scripts first (`sync`, `value --lineup`, `matchups`, `stream`, `denial`), then the web research for the games the call turns on. If a piece of news genuinely does not exist yet (Friday's final report on a Thursday), say what is known now, what would change the call, and which routine re-checks it and when (the Sunday inactives run) — a stated follow-up that is already scheduled, not a request for Ben to go and look. Say plainly when a search found nothing.

## Sequencing

Every routine reads `reports/actions.json` before writing. Open actions from the other routines are standing commitments this week, not suggestions to override. Conflicts over the same player get linked with `after` / `if_not` per `docs/ACTIONS.md`, and the compiler refuses to write `reports/actions.json` when a conflict is left unlinked.

The same applies one level up, in **both directions**, because every action's case is measured against one baseline and so no action can see another's effect: two open actions that between them **shed** a position down to what the lineup starts, and two that between them **bring in** two more bodies than it starts, both have to be linked or reduced. The second half of that is why a card once carried a $20 claim for a fourth running back plus two trade offers each bringing a back home, all three arguing one need.

## Claims of fact

The snapshot settles who is rostered and the compiler checks everything it can derive from it. The one class of claim it cannot check is the one an add or a trade usually turns on — a player's **role, health, or return date** — so every `add` and `trade` carries `evidence` (`{note, url, as_of}`, or `null` for "this rests on the roster alone"), and the card renders it as a link Ben can click. See `docs/ACTIONS.md` "Evidence". This is not citation for its own sake: a $20 bid once shipped on "his return is still weeks off … not close to being activated" when the player's own coach had him on track for two weeks later, and nothing in the system could contradict it.

Two related habits the compiler now enforces rather than requests: read a partner's own roster before describing what an offer asks of them (the card computes it into the `Asks` line, so a report that contradicts it is wrong on the record), and trust `no_cover_positions` over your own count of a position — it re-solves the lineup without one body there, so a flex slot a spare receiver could fill is not a shortage. A move the compiler works out to be net-negative on the calendar is marked **costs more than it fixes** on the card; that is a computed fact, not a veto, and the report is where the case for making it anyway belongs.

## Usage discipline

Ben is on a usage-metered plan. The dashboard costs nothing; every scheduled run costs tokens. Read only what the task needs (the watcher runs its two scripts before reading anything else and stops on UNCHANGED); web-research only the handful of candidates a decision turns on, never the whole trending list; and mechanical jobs — the inactives lookup, the roster watcher — belong on Haiku, judgment jobs on Sonnet, nothing on Opus. Model choice lives in each routine's settings (`docs/ROUTINES.md`).

## Report voice

Reports in `reports/` and the dashboard's own copy are written for Ben, not for the machine. Say what's true in plain English; keep the plumbing out of the copy — no command lines, no snapshot field names (`games_have_started`, `season_start_date`, `faab_bid`), no "scanned `data/league/snapshot.json`". The prime directive still requires the sync, and the report should still say the data is fresh and where the calendar stands — as a sentence a manager would read ("Read off a fresh sync; Week 1 hasn't kicked off yet"), not as evidence of compliance. Naming a slash command Ben can run (`/lineup`) or a doc he can open (`docs/LEAGUE.md`) is fine; those are for him. Same on the dashboard, only more so: The card shows the move and its one-line reason; the facts, the source and the fallbacks open on demand, as short statements never paragraphs. The full write-up stays folded by section and on GitHub. The page shows what to do, what happened, and when — a date rather than a report filename, a reason for a move rather than an exception string, and no explanation of how the system reached it.

**Lineups are listed in Sleeper's order** (Ben, 2026-11-16) — in a report, a chat answer, or on the card: the league's starting slots in the order the snapshot's `starting_slots` gives them (QB, RB, RB, WR, WR, TE, FLEX, SUPER_FLEX, K, DEF), then the bench. Never group the two quarterback slots together or lead with the slot that changed; Ben reads the list against the app top to bottom.

## Layout

- `config.json` — league/user IDs (public data, committed)
- `scripts/sleeper.mjs` — API client; `scripts/sync.mjs` — snapshot builder; `scripts/actions.mjs` — compiles report action blocks into `reports/actions.json`
- `scripts/value.mjs` / `scripts/value-core.mjs` — the points model: best lineup per week by projection, and what any add, drop or trade does to it. `--check` uses it on every add, drop and trade
- `scripts/outlook.mjs` — the forward view: positional counts, and every week ahead I can't field a legal lineup. Runs inside every sync; also a what-if tool (`--add` / `--drop`)
- `scripts/stream.mjs` — the weekly kicker/defense question: who I hold, who they play, and every unrostered option with its opponent (`--pos K`, `--season`). The snapshot's `team_schedule` is what makes this answerable — opponent per remaining week, per NFL team, out of the same schedule fetch that gives byes
- The snapshot's `available` block is the real free-agent pool by position — `trending` is Sleeper-wide noise and hides most of it
- `ask/`, `scripts/ask-bundle.mjs`, `scripts/outlook-core.mjs` — the "Ask about this card" page Ben publishes as a claude.ai Artifact; see `docs/ASK.md`
- `scripts/forecast.mjs` / `scripts/forecast-core.mjs` / `scripts/forecast-data.mjs` — the lineup decision model (`docs/MODEL.md`); data cached under `data/model/`. `research/2026-12-15-backtest/` holds the backtest that chose it
- `scripts/matchups.mjs` — the weekly matchup sheet for `/lineup`: my players grouped by NFL game, both sides' QBs by depth chart (the snapshot's `team_qbs`), my opponent's starters in each game, close calls, byes, what each player's opposing defense allows his position (`defense_vs_position`, league scoring, ranked), and a Calls table for every position with a choice: opponent-adjusted estimate and last-three-game usage (`production[id].usage`). Betting lines and weather come from research, not from here
- `scripts/denial.mjs` / `scripts/denial-core.mjs` — who else gains from a free agent, who is bidding, and whether he is a block, a trade chip, or a contested case the lineup model can't explain
- `scripts/league-facts.mjs`, `scripts/new-season.mjs`, `docs/league-constants.json` — the league's rules as data. Every sync compares the live league to the baseline and prints **LEAGUE RULES CHANGED** (also `snapshot.rules_drift`); `new-season.mjs --season <year> [--write]` finds next season's league (Sleeper makes a new one each year), shows every rule that moved, and rewrites `config.json`. `docs/NEXT-SEASON.md` is the rollover checklist
- `snapshot.transaction_history` — every transaction this season (bids, losing bids included), oldest first; `snapshot.transactions` is still the last two weeks. `denial.mjs` prices a block from what each rival has actually paid
- `scripts/league-activity.mjs` — what the other 11 managers have done, and who they dropped that's still claimable
- `scripts/selftest.mjs` — `npm test`, offline. Run it after touching `actions.mjs`, `outlook.mjs` or `sync.mjs`; every case in it is a bug that shipped once
- `data/` — gitignored cache (`players.json` refreshed when >24h old; `league/snapshot.json` per sync)
- `.claude/skills/` — `/lineup`, `/waivers`, `/trade`, `/inactives`
- `docs/` — league facts, season plan, resume doc, `docs/ACTIONS.md` (the "Do now" card contract)
