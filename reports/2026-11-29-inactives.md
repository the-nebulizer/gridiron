# Week 12 inactives check — nothing out, one deadline fix

```actions
{
  "week": 12,
  "verdict": "No starter is Out, Doubtful, or inactive. Thursday's lineup report had the wrong deadline for the Bowers-for-Gesicki swap — corrected in that report directly: it locks at Gesicki's own kickoff (CIN@NO, 1:00pm ET today), not tonight's Raiders-Browns game.",
  "next_check": "Trades, Mon 7am",
  "actions": []
}
```

Read off a fresh sync this morning. Thursday/Friday's early games are already final, today's Sunday slate hasn't kicked off yet, and nothing on my roster carries a worse tag than it did Thursday.

## Checklist

- ACTIVE: no change — Jared Goff (QB) — his game (DET vs CHI) was already played and is final; nothing to do.
- ACTIVE: no change — Jaylen Warren (RB, FLEX) — his game (PIT vs DEN) was already played and is final; nothing to do.
- ACTIVE: no change — Denver Broncos (DEF) — their game (at PIT) was already played and is final; nothing to do.
- ACTIVE: no change — Mike Gesicki (TE) — plays 1:00pm ET today vs New Orleans. Official inactives for 1:00pm games post around 11:30am ET — not out yet. **But this is the slot with an open move:** see below.
- ACTIVE: no change — Kirk Cousins (QB, SUPER_FLEX) — plays 1:00pm ET today at Atlanta. Inactives not out yet.
- ACTIVE: no change — Will Reichard (K) — plays 1:00pm ET today at Atlanta. Inactives not out yet.
- ACTIVE: no change — Stefon Diggs (WR) — plays 4:25pm ET today at Arizona. Inactives won't post until roughly 2:55pm ET — too early to know.
- ACTIVE: no change — Ashton Jeanty (RB) — plays 8:20pm ET tonight (flexed to Sunday Night Football) at Cleveland. Inactives won't post until roughly 6:50pm ET — too early to know.
- Bucky Irving and Tetairoa McMillan both play each other Monday night (CAR at TB); nothing to check for either on a Sunday-morning run.

## The one open move: Bowers for Gesicki at TE

Thursday's lineup report called for benching Mike Gesicki and starting Brock Bowers at TE, and that's still the right call — Bowers is still only Questionable (no downgrade in today's sync or in this morning's news search), and he's well ahead of Gesicki on the matchup: Bowers projects 11.7 with an 18.3 matchup-adjusted estimate on 68% snaps and 6.7 targets a game over his last three, against Cleveland (12th-most generous defense to TEs). Gesicki projects 6.5 (9.8 adjusted) on a 45% snap share. `value.mjs --lineup` already has Bowers in the optimal lineup, and the matchup read agrees — no disagreement to research further.

**The correction:** Thursday's report gave the deadline as "before Sunday night's Raiders-Browns kickoff" and even argued explicitly for waiting until Sunday evening. That's wrong, and I've fixed it directly in that report rather than leaving two different deadlines on the card. Sleeper locks a player's slot at *his own* kickoff — and the player sitting in the TE slot right now is Gesicki, whose game (Bengals-Saints) kicks off at **1:00pm ET today**, more than seven hours before the Raiders-Browns game Bowers is actually in. There's no "wait for Sunday evening" option: if the swap isn't made by 1:00pm ET, Gesicki locks into the TE slot for the week regardless of what Bowers does tonight. Make the swap before 1:00pm ET.

## What I don't know yet

No official inactive list has posted for any of today's games — it's still morning, and the 90-minutes-before-kickoff window hasn't arrived even for the 1:00pm games. A web search this morning turned up no late-breaking downgrades for any of my nine starters, or for Bowers beyond his existing Questionable tag. Diggs (4:25pm) and Jeanty/Bowers (8:20pm tonight) are in later games — their inactive lists are hours away and nothing here should be read as confirming them active beyond "no news of a problem as of this morning." There's no further automated check scheduled today; the next routine run is Monday's trades check.
