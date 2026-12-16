# Actions contract — the "Do now" card

The dashboard's top card lists concrete moves for Ben to make in the Sleeper app. Those moves are **structured data written by the routines and re-verified live by the page**, never prose scraped from a report. This file is the contract between the three parts:

1. Every report in `reports/` starts with an **action block** (below).
2. `node scripts/actions.mjs` validates each newest report against a fresh snapshot and compiles `reports/actions.json`.
3. `docs/index.html` reads `reports/actions.json`, checks each action against live Sleeper rosters, and renders the card.

The prime directive applies at every step: an action that names a player who is not provably where the action says they are is a validation error **at write time**, and `--check` fails.

There is a second, softer case the contract has to handle, and getting it wrong broke the whole loop once: an action written days ago that has since been **done** (Ben made the move) or **gone** (someone else took the player). Those are the system working, not a bad report. The compile carries them through with a `state` so the card can show them; only genuinely open actions are held to the strict rules. Until 2026-09-15 the compile revalidated everything as if freshly written, so acting on the advice — winning the claim, making the lineup swap, having the trade accepted — made the next routine's compile exit non-zero and publish nothing.

## 1. The action block (in every report)

Directly under the report's `# H1` line, before any other content, a fenced code block tagged `actions` containing one JSON object:

````markdown
# Week 2 waivers — one add clears the bar

```actions
{
  "week": 2,
  "verdict": "Add Justice Hill now; drop Bryce Young to make room.",
  "next_check": "Lineup, Thu 7am",
  "actions": [
    {
      "kind": "add",
      "player": "<id from snapshot trending.adds>",
      "drop": "9228",
      "mode": "fcfs",
      "urgency": "now",
      "deadline_label": "first-come-first-serve, $0",
      "why": "Henry handcuff with a pass-down role; Young is your QB4 and never starts."
    }
  ]
}
```

Rest of the report: the supporting argument, in prose.
````

Every id in a block comes from the snapshot you just synced; never type one from memory. The block is required even when there is nothing to do: `"actions": []` with a `verdict` such as "Hold — nothing clears the bar." The card shows the move and its one-line reason; the facts, the source and the fallbacks open on demand, as short statements never paragraphs. The full write-up stays folded by section and on GitHub. The Brief view leads with the `verdict` and links to the write-up on GitHub. On GitHub the block shows as a code block.

### Top-level fields

| field | type | rule |
|---|---|---|
| `week` | integer | The NFL week the report is about. Required. Sleeper flips its week number on Tuesday, so only `start` actions expire — by week, or by their own kickoff, whichever comes first (see "stale" below); every other kind stays open until it is done or a newer report of the same type replaces it. |
| `verdict` | string | One sentence a human reads first. Required, non-empty. |
| `next_check` | string | The next routine due to run after this one, whatever its type — the weekly cycle is trades Mon 7am → waivers Tue 7am → lineup Thu 7am → inactives Sun 10am → trades. So a waivers report says `"Lineup, Thu 7am"` and a lineup report says `"Inactives, Sun 10am"`. Shown in the card's empty state. Required. |
| `actions` | array | Zero or more action objects. Required. |

### Action object

Common fields:

| field | type | rule |
|---|---|---|
| `kind` | enum | `add` · `drop` · `start` · `ir` · `activate` · `trade` |
| `player` | string | Sleeper player id (`"4881"`), or team code for a defense (`"BUF"`). Not used for `trade`. |
| `urgency` | enum | `now` · `before_kickoff` · `by_tuesday` · `this_week` · `optional` (sort order, highest first) |
| `deadline_label` | string | Optional. Human deadline, e.g. `"before Sun 1:00pm ET"`. Card falls back to a default per urgency. |
| `why` | string | One sentence, at most 200 characters. Required. |
| `id` | string | Optional. Compiler generates `<source>:<kind>:<player>` (`<source>:trade:<with>` for trades) when absent. **Required, and must be distinct, when a report makes more than one trade offer to the same partner** — two offers with no `id` both default to the same `<source>:trade:<with>` key, which is rejected at write time rather than silently collapsing to one (see "Sequencing"). |
| `after` | string | Optional. Id of an action that must be **done** before this one makes sense. The card nests this under it as "Then". |
| `if_not` | string | Optional. Id of an action this one is the **fallback** for: do this only if that one is declined, dismissed, or no longer possible. The card nests this under it as "if declined" (parent is a trade) / "if that misses" (parent is an add) / "if that falls through" (parent is any other kind — a `start`, `drop`, `ir` or `activate`, all legal). |
| `value_note` | string | Optional, `add` only, ≤200 chars. The one sentence that overrules the points model: what the projection misses (a return date, keeper value, Ben's stated preference). Required by `--check` when the chosen drop is more than 5 projected points (rest of season, net of cover) worse than the best drop, or when the swap loses points both this week and after. Rendered on the card as "Why anyway". |
| `purpose` | enum | Optional, `add` only: `"block"` (keep a rival from getting him), `"trade_chip"` (hold him to sell), or `"cover"` (insurance at a position the outlook lists in `no_cover_positions` or `thin_positions`, counted after the claim's own drop when the dropped player is tagged Out; checked against that list, since the lineup model scores a backup at zero). Required when a waiver bid above $0 adds nothing to my own lineup this week or rest of season. `--check` runs `scripts/denial-core.mjs` and refuses a `block` with no rival who matters gaining, or a `trade_chip` with no team that would start him — unless the player is `CONTESTED_CHECK` (the market is bidding on him) and `value_note` gives the reason. |

Per-kind fields and validation (all checked against `data/league/snapshot.json`):

| kind | extra fields | validation | live "done" test on the dashboard |
|---|---|---|---|
| `add` | `drop` (id, optional), `mode` (`fcfs` or `waiver`), `faab` (integer $, waiver mode only), `displaces` (starter id or `null`, required — see "The case"), `evidence` (object or `null`, required — see "Evidence") | `player` rostered by **no** team in the league; `drop` (if given) on my roster; `faab` between 0 and my `faab_remaining`; `mode: "fcfs"` only while the pool really is first-come-first-serve, which is read off the league's own transaction log rather than the calendar: always true before kickoff, and true in season once a `free_agent` add has **completed this week** (a claim that had to clear waivers is logged as `waiver`, with a bid). No such evidence yet this week and an `fcfs` add is rejected — the safe direction, since "add now, $0" about a player who actually locks until Wednesday is the mistake with a deadline on it. This used to be gated on `games_have_started` alone, which is right only until the week's waiver run happens; afterwards Sleeper hands the pool back out for the rest of the week, and that window is exactly when a streamed kicker or defense gets picked up | `player` on my roster. If another team rostered them first, the card shows "taken by <owner>". |
| `drop` | — | `player` on my roster | `player` no longer on my roster |
| `start` | `slot` (one of the league's non-BN positions), `for` (id of the starter being benched, optional) | `player` on my roster and not in `reserve` (IR has to be activated first); `player` not on a bye this week; `player`'s team, and `for`'s team if given, still `pre_game` in `snapshot.games` (Sleeper locks a player's slot at his own kickoff, so a swap naming either side of a locked slot is rejected); `player`'s position must be legal in `slot`; `for` (if given) currently in my starters **and currently holding that same `slot`** (the swap must be in place, or it empties `for`'s slot); with no `for`, `slot` must already be empty | `player` in my starters and `for` (if given) not in my starters |
| `ir` | — | `player` on my roster and not already in `reserve`; the IR slot must have room (`league.reserve_slots`, netted against any `activate` in the same set) | `player` in my `reserve` |
| `activate` | — | `player` in my `reserve` | `player` on my roster and not in `reserve` |
| `trade` | `with` (roster_id), `give` (ids), `get` (ids), `message` (sendable offer text, optional), `displaces` (starter id or `null` for the first player in `get`, required — see "The case"), `evidence` (object or `null`, required — see "Evidence") | `with` ≠ my roster_id; every `give` on my roster; every `get` on `with`'s roster | every `get` on my roster. The page cannot see pending offers, so trades also get a manual "dismiss" on the card. |

Prefer one `start` with `for` over a separate bench instruction. Never emit an action that leaves a starting slot empty — this is now enforced rather than merely asked for: a `start` whose `for` holds a different slot is rejected, as is a kicker in the QB slot or any other position/slot mismatch.

### The case — why this move, in four lines

A move on the card has to convince Ben in five seconds, without a chat and without a dissertation. The `why` sentence is the routine's judgment; the **case** is the evidence, and the evidence is computed by the compiler from the snapshot so it cannot be decorated. Every open action carries a `case` object with up to five short lines, always in this order and always with these labels (`asks` appears on trades only):

| line | answers | source |
|---|---|---|
| `starts` | Does he crack my lineup, and over whom? | the routine's `displaces`, verified by the compiler |
| `need` | Is this a position I'm short at, and what week does it fix? | computed: `outlook.roster_shape` and an outlook diff |
| `cost` | What does it spend — bid, drop, players given — and what's the market? | computed: FAAB, league budgets, `trending` rank |
| `asks` | Trades only. What does this ask of the other manager? | computed: the partner's own roster — whether they start, bench or reserve each incoming player, their depth at that position, and any injury tag |
| `later` | What does it change in the weeks ahead? | computed: outlook diff |

**The routine supplies one field: `displaces`.** Required on every `add` and `trade`; it is the answer to "who does he beat out". Either the id of a player currently in my starters whose slot the incoming player takes this week, or `null`, meaning he does not start this week — depth, a stash, or cover for a later bye. The compiler rejects an `add` or `trade` without it (a report that hasn't answered the question hasn't made a case), rejects a `displaces` who is not in my starters, and rejects one whose slot the incoming player's position cannot legally fill. A `start` needs no `displaces`: its `for` already is one.

What the compiler writes, per kind (names resolved, positions from the snapshot, weeks from `scripts/outlook.mjs`):

- **`add`** —
  `starts`: with `displaces`, "Starts over Jaylen Warren at FLEX"; with `null`, "Bench — WR5 behind Tetairoa McMillan, Stefon Diggs", and if the outlook diff shows a later week he would fill an otherwise-empty slot, "; starts Week 11" is appended.
  `need`: "TE: you have 1 — your thinnest spot · fixes W11", "QB: you have 2 — starts 2, no cover", or "WR: you have 4 — not thin · fixes nothing on the calendar". Three readings, strongest first: thin per `outlook.roster_shape.thin_positions` (can't fill the dedicated slot), uncovered per `no_cover_positions` (losing one body there leaves a slot nobody can fill — asked by re-solving the lineup without one body at that position, so a flex slot a spare receiver could take is not a shortage, while a second quarterback for a QB-held SUPER_FLEX still is), otherwise depth. "fixes W<n>" lists weeks whose `empty_slots` the move removes.
  `cost`: waiver: "$8 of $100 · 11 of 12 teams still have $100 · #8 most-added in Sleeper this week" (rank is the player's position in `snapshot.trending.adds`, or "not trending"); fcfs: "$0, first come first served"; either way "· drops Jakobi Meyers (WR, bench)" when there is a drop.
  `later`: "opens no holes", "opens a W7 WR hole" per week, or "opens a W13 SUPER_FLEX downgrade" for a week that stays a legal lineup but loses its quarterback out of a QB-eligible flex slot (`outlook.weeks[].downgraded_slots`) — a real, materially worse week the plain empty-slot check can't see; a slot that opens (of either kind) in three or more weeks is one clause, "opens a K hole in 15 weeks (W3–W17)", and any list of more than four weeks is written as a span; "· uses your last bench slot" when the add has no drop and it fills the final open spot; "· drops your only K" when the drop empties a thin position.
- **`trade`** —
  `starts`: one clause per incoming player: "Aaron Jones starts over Jaylen Warren at FLEX" or "Brian Robinson is depth (RB4)".
  `need`: the incoming positions as for `add`, then "· gives QB depth (you have 4, start 2)" — "start" counts who is in the lineup at that position today, so a superflex QB counts twice.
  `cost`: "gives Kirk Cousins, Jakobi Meyers — 0 starters, 2 bench · no FAAB".
  `asks`: the other side of the deal, read off the partner's roster rather than taken from the report — "Tally241 starts Aaron Jones, Questionable — one of 4 RBs they carry", or "amandaberry benches Brian Robinson — one of 5 RBs they carry". When every player asked for sits in the partner's starting lineup and nothing offered starts in mine, it appends "· asks them to bench a starter for bench pieces", and the compiler prints a warning as well — in both modes, never fatal, because an offer worth sending anyway is the report's call to argue. The line exists because a trades report claimed a player was "still on Tally241's bench" while the snapshot had him in their starting lineup: the compiler held that fact and never looked at it, so the card repeated the claim and the offer sat unanswered for four days.
  `later`: outlook diff with the full swap: holes and SUPER_FLEX downgrades fixed or opened (as for `add`, above), "· frees 1 bench slot" when more leave than arrive, and "· empties SUPER_FLEX this week — set a starter there before kickoff" whenever `give` includes a player currently in my starting lineup — the outlook's own "can some legal lineup be fielded" check is satisfied the moment a same-position bench body could fill the vacated slot, but nobody has actually moved there in the live Sleeper lineup, and trade review is 0 days, so the deal can land minutes before kickoff.
- **`start`** — `starts`: "Bucky Irving in at FLEX, Jaylen Warren to the bench"; `need`: the benched player's live status, "Jaylen Warren: Questionable, PIT bye W9". No `cost` or `later`.
- **`drop`, `ir`, `activate`** — `need` (position count and thinness) and `later` (outlook diff) only.

Lines are plain English, short enough to read as a table, and never contain ids, field names or exception text. The card renders whatever lines are present, in order, with the label in the left column; a missing line is simply not drawn.

Alongside the lines, every case carries **`tradeoff`** — the same outlook diff the `later` line reads, kept as data rather than prose: `{ net, fixes: [{week, slot, kind}], opens: [...] }`, where `net` is `costs_only` (opens something, closes nothing), `fixes_only`, `mixed`, or `neutral` (changes no week either way). `kind` is `hole` or `downgrade`.

It exists because the lines alone were not enough. On 2026-09-22 the top row of the card was a claim whose own case grid said "fixes nothing on the calendar" and "opens a W11 TE hole" — and the row was drawn in exactly the same weight, colour and position as a move that helps. Two neutral sentences of evidence against a recommendation are easy to read straight past. So the page now marks a live `costs_only` action **costs more than it fixes** on the row itself, and leaves the specifics to the `later` line below it. The flag is computed, never written by a routine, and it is not a veto: a move can be worth making for reasons the calendar can't see, and the report is where that argument goes.

One artifact worth knowing, since it looks like a bug and isn't: fixing a week that previously could not be filled at all can *reveal* a SUPER_FLEX downgrade that was always latent (the downgrade check only runs on weeks that field a legal lineup), so such a move can read as `mixed`. It can never produce a false `costs_only`, because the reveal requires a fix.

One rule falls out of the case and the compiler enforces it at write time: **depth is priced like depth.** An `add` with `displaces: null` at a position that is not thin **and not otherwise uncovered** (the same two-tier `thin_positions` / `no_cover_positions` test `need` reads above — a backup QB is real need at 2-for-2 in superflex even though no *dedicated* slot is short), bidding more than 10% of my remaining FAAB, fails `--check` ("a fifth WR who doesn't start is not a $15 player — name who he displaces, or price him as a stash"). The compile, which runs over older reports, downgrades that to a warning.

An action from a report written before this rule exists (no `displaces`) compiles with a `starts` line that says so — "The report didn't say who he displaces" — rather than failing the compile; the next run of that routine rewrites it.

### Points — what the move does to the best lineup

Every `add`, `drop` and `trade` is scored by `scripts/value-core.mjs`: the best legal lineup, solved as an assignment for every week left, with the move against without it. Points are this league's scoring applied to real box scores (validated exactly against Sleeper's credited matchup points) and Sleeper's weekly projections; injury tags zero a player for the current week only, because projections don't know about injuries. The case carries:

- `points` — "+8.5 this week · +4.3 rest of season · 0 playoffs", rendered as "Projected points".
- `better_drop` — present when another drop scores more than 5 points better; rendered as "Better drop".
- `override` — the action's `value_note`, rendered as "Why anyway".
- `value` — the same numbers as data, with `by_week`.
- The cost line's drop now carries what that player has done: "drops Bryce Young (QB, bench, 27.7/g in 4 games)".

`--check` refuses, with the alternative in the message: (1) a drop more than 5 points worse than the best one, without `value_note`; (2) an add that loses points this week and over the rest of the season, without `value_note`; (3) a waiver bid above $0 on a kicker or defense whose game comes after the next waiver run when the league reopens free agency after each run (`snapshot.free_agency`), unless a rival who matters to my season would also take him (this week's opponent wanting the same defense is the usual case; the card then carries a note) or `value_note` says why (Ben, 2026-12-08: price a defense at whatever makes sense); (4) any trade that does not project better over the rest of the season and in the playoffs — Ben's standing rule is that an offer goes out only when he is certain to be better off, and there is no override for it. A trade that costs points this week but is ahead over the season on the forecast and on Sleeper's projection and in every playoff week passes with a note (Ben, 2026-11-20), shown on the card as "Why anyway"; one that costs this week and isn't ahead on Sleeper's projection is refused. (5) a waiver bid above $0 that adds nothing to my lineup, without `purpose`; and a `purpose` that `scripts/denial-core.mjs` cannot support. (6) a trade that is worse in any playoff week, on the forecast or on Sleeper's raw projection (since 2026-12-15; before that the second method was the matchup-adjusted estimate, retired by `docs/MODEL.md`). All point numbers the compiler uses are the forecast's when the sync built one. The playoffs are single elimination, so a playoff total cannot carry a week that loses (`tradeValue` in `scripts/value-core.mjs`; no override).

### Evidence — the claim a move rests on

The snapshot settles who is rostered, and the compiler checks every claim it can derive from it. What it cannot check is the class of claim an `add` or a `trade` usually turns on: a player's **role, health, or return date**. That arrives from web research and lands in the report as prose, where nothing can falsify it.

It went wrong exactly there. A waivers report argued a $20 bid — a fifth of the budget — partly on "Charbonnet's own bye-week return is still weeks off the earliest optimistic date, and he's not close to being activated", when his own coach had him on an aggressive timetable he was on track to meet, targeting Week 5. The player being bought was the backup to the man that return would displace.

So every `add` and `trade` carries `evidence`, and it follows the `displaces` pattern exactly — an explicit answer is required, and one of the answers is "none":

| value | meaning |
|---|---|
| `{ "note": "<one sentence, ≤200 chars>", "url": "<http(s) link>", "as_of": "<YYYY-MM-DD>" }` | the outside claim, and where it came from. `as_of` is optional |
| `null` | the call rests on the roster alone — no outside claim to check |
| key absent | rejected by `--check`; a compile over an older report notes it and sets `evidence_missing` |

`url` must be `http://` or `https://`. The card renders the note as a link, and `reports/actions.json` is re-read from the repo at runtime, so a `javascript:` or `data:` url is a script injection rather than a source — refused at write time, and rendered as plain text rather than a link even if one somehow arrives.

Two things this buys, and only the second is about citation: the card gives Ben a link he can click, so the argument is auditable rather than asserted; and writing the sentence down forces the routine to confirm it read the claim rather than remembered it. `null` is never a workaround — a report whose `why` makes an injury or role claim while `evidence` is `null` is contradicting itself in a way a reader can see.

### Sequencing — the standing order and explicit dependencies

Actions from four routines land on one card, so they must not contradict each other. Two mechanisms, both enforced by the compiler:

**The standing order** (fixed, printed on the card, the same every week):

1. **Lineup moves before their kickoff.** Free, time-locked, never wait on anything.
2. **Waiver claims by Tuesday night.** They never wait for a trade. Claims process Wednesday morning in bid order.
3. **Trade offers, any time.** A player you have offered is locked in Sleeper until the other manager answers, and there is no deadline on that answer (this league's trade review is 0 days, so an accepted offer processes at once). An offer sent Monday can still be pending on Wednesday morning, so **any player in an open offer is unavailable as a drop for that week's claims**.

**Explicit dependencies** (`after` / `if_not`, above) whenever two actions touch the same resource. The compiler rejects a set of actions that conflicts without a link:

- Two open actions that **consume the same rostered player** (as `drop`, `give`, `for`, the player a `start` puts in, or the subject of `ir` / `activate` / `drop`) must sit in the same `after`/`if_not` chain — a direct link, or a path through other linked actions (a correctly sequenced `a <- b if_not a <- c if_not b`, all touching the same player, is not a conflict just because `a` and `c` aren't linked to each other).
- Two trade offers to the **same partner in the same report** are not a conflict by themselves — a primary offer plus an `if_not` fallback, or two genuinely separate offers, are both real, documented patterns, and every offer that validates survives (see "The compiler" below for how this differs from one report superseding another's offer to that partner). What *is* rejected, unconditionally, `if_not`/`after` included: two offers to one partner with no explicit `id` (both would default to the same `<source>:trade:<with>` key), and two offers to one partner with an identical `give`/`get` (a restatement, not a second offer, even when their `id`s differ) — the fix for either is a distinct `id` per real offer, not a link.
- Two open actions that **give up different players at the same position** must be linked too, whenever their combined loss would leave the roster at or below `outlook.roster_shape.lineup_demand` for that position. Every action's case is measured against one baseline on purpose — so that two actions in a compile agree with each other — which means neither can see the other's `give`. Two trade offers each shedding a quarterback therefore both reported the four on the roster today, while between them they left two. The compiler cannot decide which world is true; the report must, with `if_not` for alternatives or `after` for a sequence. Genuine surplus is left alone: shedding two of six wide receivers when the lineup starts three is not a conflict.
- The same rule on the **acquiring** side: two or more unlinked actions that each bring in a body at one position, where together they would leave the roster two or more past what the lineup starts there. Identical blind spot, identical cause — each action's `need` line reads the baseline as if the others never happened. `if_not` alternatives count once (at the component's largest single arrival), and filling a real hole never trips it, since a position short of its slots ends level rather than deep. Strict under `--check` (the routine writing the report must link them or drop one); a warning at compile time, so one routine's open action can never stop another from publishing. This is the shape the card carried on 2026-09-22: a $20 claim for a fourth running back plus two trade offers each bringing a back home, all three arguing one thin-RB need, while the kicker and defense holes that actually break weeks went unaddressed.
- Adds with no `drop` must not outnumber the bench slots that will actually be open. The baseline credits this week's own `drop` and `ir` actions (each frees a slot) and debits `activate` actions (each fills one) — trades are never credited here, since whether an offer lands is unknown. An add that is `after` a trade is checked separately, against that trade's own allowance (baseline plus its `give` minus its `get`), so a slot an accepted trade would open only counts for adds actually waiting on it. Within a baseline or a trade's allowance, adds `if_not` each other count as one alternative claim on a slot, not two — but `after` never merges two adds into one claim (both run), and two adds each `if_not` the *same* trade are still two separate claims (if the trade falls through, both still want a slot).
- A trade whose `get` outnumbers its `give` brings home more bodies than it sends away, and needs that many bench slots open the same way an add with no `drop` does — Sleeper refuses a trade the roster has no room for. Checked against the same baseline as the rule above (a trade is never credited toward its own allowance, for the same "landing is unknown" reason). A single trade whose own surplus already exceeds the open slots is an error by itself; two or more such trades that are not linked are summed, since both could land at once. `if_not`-linked trades are alternatives and count once, at the larger surplus; unlinked or `after`-linked trades are not alternatives and each counts in full.
- `ir` actions must not exceed `league.reserve_slots`, counting who is already in reserve and netting off any `activate` in the same set — so "activate X, then IR Y" is fine but a second body into a full IR slot is an error.
- An `ir` action for a player whose designation is not in `league.ir_eligible_statuses` is a warning, not an error: Sleeper's `reserve_allow_*` flags don't map cleanly onto every tag it displays, so this flags a likely-refused move without blocking the report.
- Waiver adds linked `if_not` each other are alternatives — only the most expensive one can actually be claimed, so that group's bid counts once, at its max. `after`-linked adds are not alternatives (both run) and each counts in full. The total across groups should not exceed `faab_remaining` (warning only; Sleeper skips a claim it cannot fund).
- `--check` rejects a reference it cannot resolve (against the file plus `reports/actions.json`); the compiler retargets a link whose target was superseded by a newer report of the same move, drops (with a warning) a link whose target is no longer in the compiled set so one routine's report can never block another routine from publishing, and still rejects cycles.

**Every routine reads `reports/actions.json` before writing.** Open actions from the *other* sources are standing commitments this week. A new report either avoids their resources or links to them explicitly — a waivers report must not name a drop who sits in an open trade offer unless the claim is `if_not` that trade; a trades report should prefer offers that do not include the player this week's claim intends to drop, and must say so in `why` when it cannot.

How the card treats a dependent action:

| link | parent state | dependent shows as |
|---|---|---|
| `after` | open | nested under the parent, "then", not counted as open |
| `after` | done | promoted to open |
| `after` | gone / dismissed | gone |
| `if_not` | open | nested under the parent, "if declined" / "if that misses", not counted as open |
| `if_not` | done | superseded, shelved |
| `if_not` | gone / dismissed | promoted to open |
| `if_not` | superseded | superseded, shelved — a fallback of a fallback covered a need the top of the chain already met |
| `after` | superseded | gone — the step it followed can never run |

Open primary actions are numbered in the standing order (lineup, then claims, then trades; urgency within each). The number is the order to do them in, not a ranking of how good each move is — and because a bare "1" was read as "priority 1" once, every row also carries a kind tag (`lineup`, `claim`, `trade`, `ir`) next to the number, and the case lines (above) carry the argument.

## 2. The compiler — `scripts/actions.mjs`

```
node scripts/actions.mjs --check <file>  # strict validation of one report, no write
node scripts/actions.mjs                 # compile newest report per type -> reports/actions.json
```

**The two modes are deliberately different in strictness**, and each routine runs both: `--check` on the report it just wrote, then the compile.

| | `--check <file>` | compile |
|---|---|---|
| when | write time, on your own report | after, over all four routines' newest reports |
| an action you cannot do right now | **error** — a report should never name an impossible move | depends: see below |
| already done / gone / stale | error | carried through with `state` (a stale `start` also carries a `state_reason`), logged, exempt from the strict rules and from sequencing (they hold no player, need no bench slot, spend no FAAB) |
| open but partly overtaken (its `drop` left the roster, its `for` stopped starting, its bid now exceeds FAAB) | error | **note**, printed on every run; the stale part is dropped, the run continues |
| malformed block, bad enum, unknown player id | error | error |

Lifecycle states are computed with the same tests the dashboard applies live (section 3), so the compiler and the page always agree about what "done" means.

The `state` a compiled action carries is a note from compile time, not an instruction: `docs/index.html` recomputes every action's state against live Sleeper rosters on each refresh and that recomputation wins. So an action compiled as `gone` renders as open again if the player comes back — which is the behaviour you want, and the reason the page must never be made to trust the field.

Behaviour:

- Requires `data/league/snapshot.json`. Fails if it is missing or its `fetched_at` is more than 3 hours old ("run `node scripts/sync.mjs` first").
- Resolves player ids through the snapshot first (all rosters, trending, transactions), then `data/players.json`. An id found nowhere is an error.
- Picks the newest `reports/YYYY-MM-DD-<type>.md` for each type in `waivers`, `lineup`, `trades`, `inactives`. A missing type is fine; a report without a block, or a block that fails any rule above, is an error and the script exits non-zero without writing.
- Stamps each source with `written_at`: the report's last git commit time when it is committed and unmodified, otherwise its file mtime (the report being written right now, or a checkout without git). Filenames carry only a date, and the card's "next check" line sorts sources by this rather than by filename so four reports published on one day order by when they were actually written.
- Marks a source `stale: true` when its `week` is behind `snapshot.week` (informational). Drops only `start` actions whose `week` is behind `snapshot.week`; every other kind is kept. Every compiled action carries its `week`. Separately, and even when its source isn't week-stale, an open `start` whose player or `for` has already kicked off (per `snapshot.games`) is kept but compiles with `state: 'stale'` and a `state_reason` explaining which side kicked off, rather than being dropped — the same state a week-behind `start` gets on the card (see "The card" below).
- Dedupes across sources by `kind` + `player`, keeping the action from the newest report file. Trades dedupe by **partner**, not by a single action key, and the two directions differ on purpose: within one report, every offer to a partner that validated survives (same-report collisions are already rejected earlier — see "Sequencing"); across reports, a newer report's *whole set* of offers to a partner replaces an older report's whole set, even when the older report offered more than one.
- Resolves `after` / `if_not` across all sources: a link whose target was superseded by a newer report of the same move is retargeted to the new id (noted on stderr); a link whose target is no longer in the compiled set at all is dropped with a warning and the action stands on its own, so one routine's report can never block another routine from publishing; cycles are still an error. `--check` is stricter — it rejects any reference it cannot resolve against the file plus `reports/actions.json`, since the author is editing that file and can fix it. Then enforces the conflict rules in "Sequencing" above. Every compiled action carries `after` / `if_not` when set, plus `consumes` (the rostered ids it uses up) so the page can explain a conflict.
- Writes `reports/actions.json`:

```json
{
  "compiled_at": "2026-09-15T12:03:00Z",
  "season": "2026",
  "week": 2,
  "games_have_started": true,
  "roster": { "starters": ["4881", "..."], "bench": ["..."], "reserve": ["..."] },
  "sources": {
    "waivers":   { "report": "2026-09-15-waivers.md", "week": 2, "verdict": "...", "next_check": "...", "stale": false, "written_at": "2026-09-15T12:01:44.000Z" },
    "lineup":    { "report": "2026-09-10-lineup.md",  "week": 1, "verdict": "...", "next_check": "...", "stale": true,  "written_at": "2026-09-10T12:02:10.000Z" }
  },
  "actions": [
    { "id": "waivers:add:11000", "source": "waivers", "report": "2026-09-15-waivers.md", "week": 2,
      "kind": "add", "player": "11000", "name": "Justice Hill", "pos": "RB", "team": "BAL",
      "drop": "9228", "drop_name": "Bryce Young", "mode": "fcfs",
      "urgency": "now", "deadline_label": "first-come-first-serve, $0", "why": "..." }
  ]
}
```

Every `add` and `trade` also carries `displaces` (id or `null`) and `displaces_name`, and every action carries its `case` (see "The case" above), e.g.

```json
"displaces": null, "displaces_name": null,
"case": {
  "starts": "Bench — TE2 behind Tucker Kraft; starts Week 11",
  "need":   "TE: you have 1 — your thinnest spot · fixes W11",
  "cost":   "$8 of $100 · 11 of 12 teams still have $100 · #8 most-added in Sleeper this week",
  "later":  "opens no holes · uses your last bench slot"
}
```

`roster` is the roster part of `reports/.roster-fingerprint.json` (my starter ids in slot order, bench and reserve ids sorted; not the `hurt` list), so the page can tell when the roster has moved since the actions were written. Every player id in an action gets a resolved `name`, `pos`, `team` (and `drop_name`, `for_name`, `give_names`, `get_names`, `with_owner` as applicable).

## 3. The card — `docs/index.html`

Sits above the scorebug. Reads `reports/actions.json` from raw.githubusercontent.com with a cache-buster on every refresh. Then, per action, against the **live** Sleeper rosters just fetched:

- `open` — the move is still valid and not yet made. Primary actions are numbered in the standing order (lineup, claims, trades), then by urgency, then report date (newest first). Dependents (`after` / `if_not`) nest under their parent per the Sequencing table and are not counted as open until promoted.
- `waiting` — a dependent whose parent is still open. Nested, muted.
- `superseded` — an `if_not` fallback whose parent was done. Shelved with the other closed states below.
- `done` — the live test in the table above passes. Shelved under a "Done · no longer possible · stale · superseded" toggle, together with `gone`, `stale` and `superseded` (below), each counted separately in the toggle's own label.
- `gone` — the move is no longer possible: an `add` whose player is now on someone else's roster (shown with the owner's name), or a `start` / `ir` / `activate` / `drop` whose player has left my roster. Shelved, never shown as an instruction.
- `stale` — a `start` action whose window has closed: its `week` is behind the live NFL week, or its player's or `for`'s game has already kicked off. Recomputed live here (not read straight off the compiled JSON), using the same per-team live game data the "This week" section already fetches, so a page open since before today's Tuesday rollover — or since before kickoff — still catches it correctly; that feed failing to load reads as unknown, never as kicked off. Shelved rather than dropped: the "stale" chip always shows in place of the (now moot) deadline chip, and when a reason is known — the compiler's own `state_reason`, naming who kicked off, carried straight through from `reports/actions.json` — it renders in the same muted line an open action's `why` uses, in place of that action's own (now moot) `why`. A week-behind stale, which the page recomputes with no reason to carry, shows the chip alone. Other kinds never go stale.
- `dismissed` — trades only, via a button; stored in `localStorage` keyed by action id + the source report filename, wrapped in try/catch. A dismissed trade stays hidden until a newer trades report replaces it.

Each open item is a row that opens in place. Closed: the kind tag and order number, the move in one bold line, the deadline chip, and the `why` clamped to two lines. Open: the full `why`; the **case** as chips under plain-English labels (Where he fits / The need / The cost / What they give up / Rest of season, only the lines the action carries); "Because" with the evidence host and date; for a trade its `message` with a Copy button; and a source line ("Waivers · 2026-09-15 · checked 14:02") with a link to the write-up. When a plan has fallbacks (`if_not`), a compare strip lists every option's GET / GIVE / COST / BY; a `then` step is not an option and never joins it. What each column says depends on the kind: a claim gets the player and gives its `drop`; a `start` gets the player and gives the man it benches (`for`); a `drop` and an `ir` move give the player away and get nothing; an `activate` gets him back and gives nothing; a trade gets and gives its named players. Shelved (done / gone / stale / superseded) items don't draw the case — it argued for a move that is over — but they keep a source line (who wrote it and the report date, without a "checked" time), so a closed row still says what happened and when. A `gone` row says who took the player, or that he left the roster; a dependent whose *parent* went away says so instead ("the move it followed was dismissed"). On a phone the bottom rail carries the same "costs more than it fixes" flag as the row it repeats. One "Sleeper ↗" link in the card header (the phone also has it in a bottom rail), not per item. A dependent leads with "if declined", "if that misses", "if that falls through" or "then" and nothing more — which player the two actions contend over is the compiler's business, not the reader's. A dependent whose parent is not in the file at all (a malformed `actions.json`) is still drawn, flat, leading with "depends on a move no longer listed".

**Mechanical alerts** the page computes itself from live data and shows under the actions as "Heads up" (they need no judgment and never go stale). Anything that needs Ben before kickoff always shows in full — an urgent alert, an injured starter, a bye no one on the roster can cover; only the remaining notes (free agents, covered byes, watch items) fold behind "N more notes", two of them staying in view when nothing urgent is up. A heads-up whose player already has an open action in the card above is suppressed — the routines have already turned it into an instruction, so it isn't also raised as a separate alert:

- a starter carrying any injury tag, with the kickoff to decide by (Out/Doubtful/IR/PUP red; Questionable amber);
- an empty starting slot (red);
- a player in the IR slot with no injury designation (amber);
- the page's existing items: a claimable player another manager just dropped, a hot free agent nobody rosters, a bench player out for the season, byes within three weeks.

Before `season_start_date` an injury tag is a camp designation, so the routines' action blocks should not turn one into a `start` action; the page still shows the tag.

**Empty state**: "Nothing to do." followed by the `next_check` of the freshest non-stale source, plus any heads-up alerts. Never a blank card.

**Roster drift**: if the live roster differs from `actions.json.roster`, a one-line note says the roster has changed since these were written and the watcher re-runs within the hour.

## 4. Who runs what

- Each skill (`/waivers`, `/lineup`, `/trade`, `/inactives`) writes the block, runs `node scripts/actions.mjs` and stops on failure, then publishes the report and `reports/actions.json` in one commit: `node scripts/publish-report.mjs reports/<file>.md reports/actions.json "report: week <N> <type>"`.
- The roster watcher regenerates all four reports after any move, recompiles, and commits the reports, `reports/actions.json` and the fingerprint together.
