# Rummy rules audit

Scope: backend `src/rummy/*` (engine, service, gateway, controller, repository, DTOs) and a read-only review of the
player app (`crypto-payment-user`: `RummyTablePage.tsx`, `RummyLobbyPage.tsx`, `styles/rummy.css`, `lib/tableSession.ts`).
Wallet, payment and finance code were not touched and nothing was added to money functionality.

Verification status legend: **Verified by test** (a unit test in `src/rummy/rummy.engine.test.ts` proves it) ·
**Verified by reading** (read the code; no test) · **Bug, fixed** (test written, engine changed) ·
**Bug, open** (proven or certain, not changed because the right answer is a product decision or a bigger change) ·
**Needs product decision** · **Unverified** (needs a database or multi-client test that this pass did not run).

## 1. Variant actually implemented

| Question | Answer from the code |
|---|---|
| Family | **Points Rummy**, one hand at a time, settled per hand (`rummy.engine.ts:1-15`). Not Pool, not Deals. |
| Hand size | 13 cards. |
| Decks / jokers | **One 52-card deck. No printed jokers, no wild joker.** The header comment mentions a "printed joker" but nothing implements it. |
| Players | `maxSeats` 2-6 (`dto/rummy.dto.ts:79`), default table is **4 seats** (`rummy.repository.ts:172`). A single deck can deal only 3 players (see R-03). |
| Point value | USD per point, per table (`pointValue`). |
| Scoring | 2-9 face value; 10, J, Q, K, A = 10; cap **80** per loser per hand (`RUMMY_MAX_POINTS`). |
| Drops | First drop **20**, middle drop **40** (`rummy.constants.ts`). |
| Declaration | Player draws, then melds 13 of their 14 cards; the 14th is discarded automatically. Needs **at least one pure sequence**. Others never arrange their cards. |
| Settlement | Each loser pays `min(points, 80) x pointValue` (now also limited to their stack) to the winner. **No rake.** |
| Turn clock | 45 s (`RUMMY_TURN_TIMEOUT_MS`); on expiry the server draws from the closed deck and discards that same card. |
| Buy-in | The seat is created against the wallet; when a hand starts, the **whole wallet balance** is reserved as the stack. |

This is a simplified Points Rummy. It is not 13-card Indian Rummy as played online (2 decks + printed jokers + wild joker,
two sequences, show/arrange phase, 80-point invalid-show penalty). Where that matters the rows below say "Needs product
decision" rather than assuming the Indian rules.

## 2. Summary

**Fixed in this pass (each has a failing-before / passing-after unit test):**

| ID | Fix | File |
|---|---|---|
| R-06 | After a player drops, the turn went to the **first** active seat instead of the **next** one | `rummy.engine.ts:304` (`nextSeat`) |
| R-11 | Q-K-A (ace high) was rejected as a pure sequence | `rummy.engine.ts:96` (`isPureSequence`) |
| R-16 | "Middle drop" (40) only applied if you dropped *after drawing in the same turn*; dropping at the start of any later turn cost only 20 | `rummy.engine.ts:300,331` (`dropPenaltyFor`, new `hasDrawn`), `rummy.service.ts:329` |
| R-20 | **Chips were minted** when a loser's stack was smaller than the points they owed: the winner was credited the full amount while the loser only lost their stack | `rummy.engine.ts:482` |

**Open, high priority:**

| ID | Problem |
|---|---|
| R-03 | **4+ players cannot be dealt a legal hand** (one deck). Default table has 4 seats. Needs a product decision (cap at 3 seats, or two decks + jokers). |
| R-22 | `maxBuyIn` is never enforced and the **entire wallet** is reserved every hand. |
| R-27/R-28 | Actions exist only on the socket: no DTO validation, no rate limit, JWT checked once at connect. |
| R-26 | Race between `settleHand` (detaches the hand, then awaits wallet credits) and a new hand starting from a concurrent buy-in. Unverified without a DB. |

**Needs product decision:** R-01/R-04 jokers and decks, R-05 first player, R-09 two sequences, R-10 loser arrangement,
R-15 invalid declaration penalty, R-17 auto-drop after repeated timeouts, R-24 reconnect model.

## 3. Rule-by-rule table

Columns: **Existing** = what the code does · **Expected** = the rule · **Problem / correction** · **Where** = backend location ·
**FE** = frontend impact · **Test** = test in `src/rummy/rummy.engine.test.ts` · **Status**.

| ID | Rule | Existing | Expected | Problem / correction | Where | FE | Test | Status |
|---|---|---|---|---|---|---|---|---|
| R-01 | Deck | One 52-card deck, 13 ranks x 4 suits | 2 decks + jokers for 3-6 players in Indian Rummy | Single deck, no jokers. Product decision | `rummy.engine.ts:65` | Cards are `rankSuit` strings; jokers would need new codes and UI | "is one 52-card deck..." | Verified by test; **Needs product decision** |
| R-02 | Shuffle | Fisher-Yates with `crypto.randomBytes(4) % (i+1)` | Cryptographically secure shuffle | Secure source. Modulo bias is about 1e-8 (4 bytes mod <=52), negligible. Reshuffle of the discard pile uses the same function | `:75` | none | "shuffle keeps the same cards..." | Verified by test + reading |
| R-03 | Dealing and capacity | 13 cards x players popped from the deck, then one open card | Enough cards for every player plus an open card | 4 players use all 52 cards, so `deck.pop()` for the open card is `undefined` and the discard pile is `[undefined]`. 5-6 players deal `undefined` into hands. The default table has 4 seats. **Correction needs a decision**: cap `maxSeats` at 3 (DTO `@Max(3)`, default table 3) or add a second deck + jokers. Do not throw inside `startHand` alone: the service has already debited the wallets by then | `:253`; `dto/rummy.dto.ts:79`; `rummy.repository.ts:172`; `rummy.service.ts:433-468` | A 4-seat table shows "0/4" in the lobby today | `it.fails("deals a legal opening to 4 players")`; "3 players is the most..." | **Bug, open (critical)** |
| R-04 | Jokers | None | Printed + wild joker | Not implemented. Impure sequences and joker sets cannot exist | n/a | Needs joker card rendering and meld UI | `it.todo` x2 | **Needs product decision** |
| R-05 | First player | Always the lowest seat index (`turnOrder[0]`), every hand | Random or rotating dealer | First-move advantage; no dealer concept | `:255` | Turn indicator only | none | **Needs product decision** (low) |
| R-06 | Turn order | `nextSeat` filtered active seats then `indexOf(fromSeat)`; a seat that just dropped is not in the list, so `indexOf` was -1 and the turn went to the first active seat | Next active seat after the one that acted | **Fixed.** With seats 0-3, seat 2 dropping gave the turn to seat 0 and skipped seat 3. Open sub-issue: `scheduleTurnTimeout` and `cashOut` use `turnOrder.find(first active)` when the acting seat leaves mid-hand (`rummy.service.ts:140`) | `:304`; service `:140` | none | "turn passes to the NEXT seat...", "wraps round", "skips dropped seats" | **Bug, fixed**; service fallback **open** (low) |
| R-07 | Draw | One draw per turn from closed or open pile. Empty closed deck: reshuffle discards except the top. Both empty: error | Same | Correct. If both piles are empty the player can only drop | `:349-375` | `discardTop`, `closedDeckSize` are the only pile info exposed | "draw_closed...", "draw_open...", "rebuilt from the discards", "nothing left" | Verified by test |
| R-08 | Discard | Must have drawn; card must be in hand; goes on the pile; turn passes | Same (no extra restriction on re-discarding an open-picked card) | Correct for this variant | `:377` | none | "must draw before discarding...", "discard puts the card..." | Verified by test |
| R-09 | Declaration composition | >=1 pure sequence, all other groups valid sequences or sets | Indian Rummy: **two** sequences, at least one pure | A hand of one pure sequence and sets is accepted. No second-sequence rule | `:145` | Declare modal has no client rule check | "CURRENT: one pure sequence plus sets..." | **Needs product decision** |
| R-10 | Loser scoring | `scoreHand(hand)` = value of **all** 13 cards, capped at 80. Losers never arrange | Show, then others arrange; only unmelded cards count (80 if no pure sequence) | A loser with a pure sequence and sets still pays the full hand value. In practice almost every loser pays 80 or close | `:480-490` | Result message shows capped points | "CURRENT: a loser's melds do not reduce their points" | **Needs product decision** |
| R-11 | Pure sequence | Same suit, consecutive, 3+ cards, ace low only | A-2-3 and Q-K-A valid, K-A-2 invalid | **Fixed.** Q-K-A and J-Q-K-A were rejected. Wrap-around still rejected | `:96` | Server is now more permissive than any client hint. The modal does no meld validation | "ace is low or high", "rejects wrap-around" | **Bug, fixed** |
| R-12 | Impure sequence | n/a | Sequence with a joker | No jokers | n/a | n/a | `it.todo` | Not applicable until R-04 |
| R-13 | Sets | 3-4 cards, same rank, distinct suits | Same | Correct | `:113` | none | "sets" block | Verified by test |
| R-14 | Cards at declaration | Hand is 14 after the draw; melds must total exactly 13; the spare card is discarded; every meld card must be in the hand (consumed once) | Same | Correct. UI mismatch: the modal allows 0 unassigned cards (14 grouped), which the server rejects with "Must meld exactly 13" | `:389-425` | See section 6 | "valid declaration...", "a card cannot be melded twice", "exactly 13" | Verified by test |
| R-15 | Invalid declaration | Rejected with an error; no penalty; the player can retry; the clock keeps running | Usually 80 points and the hand continues | No penalty at all. Free retries | `:411-414` | Modal shows the error | "invalid declaration is rejected... (no penalty)" | **Needs product decision** |
| R-16 | Drop points | First drop 20, middle drop 40 | Middle drop = any drop after your first draw | **Fixed.** `drew` is reset to `false` after every discard, so "middle drop" only counted when you dropped after drawing in the same turn. Dropping at the start of every later turn cost only 20, so the 40 was avoidable. New `hasDrawn` flag (optional, in-memory state only) plus `dropPenaltyFor` used by the engine and `cashOut` | `:300,331`; `rummy.service.ts:329` | none | "dropping at the start of a LATER turn...", "dropPenaltyFor reads both flags" | **Bug, fixed** |
| R-17 | Timeout | Auto-draw from the closed deck, discard that same card, pass the turn. If already drawn, discard the last card. If no card can be drawn, drop. | Same, plus auto-drop after repeated timeouts | A silent or disconnected player is skipped **forever** and is never dropped. Two idle players loop forever with their stacks reserved | `:515-565`; service `:176-217` | Message "turn skipped" only | skip tests; `it.todo` for N-timeouts | Skip verified by test; auto-drop **Needs product decision** |
| R-18 | Point values and cap | 2-9 face, T/J/Q/K/A = 10, cap 80 | Same | Correct | `:42,177-185` | none | "card points and score" | Verified by test |
| R-19 | Winner | The declarer, or the last active player after drops. If everyone is dropped, the lowest drop wins (tie: larger stack) | Same | `pickDropWinner` is only reachable after a force-leave; fine | `:435-458` | none | "when only one player is left..." | Verified by test |
| R-20 | Settlement (chip conservation) | Loss was `min(points,80) x pointValue` even if the loser's stack was smaller; stack floored at 0 but the winner got the full loss | Zero-sum: winner gains exactly what losers pay | **Fixed.** Example: loser stack $20, 80 points at $1: the winner was credited $80 and the loser lost $20 ($60 created). Loss is now capped at the loser's stack | `:482` | The result message can show fewer dollars than `points x value` | "chips are conserved..." x2 | **Bug, fixed** |
| R-21 | Rake | None | n/a | The game is zero-sum between players | n/a | none | conservation tests | Verified by test |
| R-22 | Buy-in and reserve | `buyIn` caps the requested amount at the wallet but the hand reserves the **entire wallet balance**; `maxBuyIn` is never checked | Stack within min..max buy-in | A $10,000 wallet puts $10,000 on the table every hand; exposure per hand is still bounded by 80 x pointValue, but funds are locked | `rummy.service.ts:265-275,418-440` | Table list shows min/max buy-in that is not enforced | none | **Bug, open** (money flow: not changed here) |
| R-23 | Round completion | `settleHand` detaches the hand, credits stacks, writes the hand row, emits `hand_ended`, starts the next hand after 2 s | Same | See R-26 for the race | `rummy.service.ts:531-573` | `hand_ended` payload carries winner and loser points | none | Verified by reading |
| R-24 | Disconnect / reconnect | Socket disconnect does nothing; the seat stays until cash-out. The client re-joins the room and gets a fresh `table_state` | A short disconnect should not forfeit; long absence should drop | No presence tracking, no "disconnected" flag, no grace timer. Server-side the hand carries on with timeout skips (R-17). Client-side, **leaving the page in-app runs `forceCashOut`, which drops you mid-hand and charges 20/40** | `rummy.gateway.ts:89`; FE `tableSession.ts:80-90` | A reload or route change mid-hand forfeits | none | **Needs product decision** |
| R-25 | Stale / duplicate actions | No sequence numbers or idempotency keys. State-machine guards make retries harmless: second `draw` -> "Already drew", repeated `discard` -> "Not your turn", repeated `declare`/`drop` -> phase/turn errors | Same, plus a state version | Retried requests return an error instead of the original result; a client acting on a stale view is caught by card-in-hand and turn checks | `:317-430` | Client shows the error string | covered by "turn, draw and discard validation" | Verified by test + reading |
| R-26 | Concurrency | The engine is synchronous, so actions on one hand cannot interleave. Buy-ins and hand starts are serialised per table (`oneAtATime`). Actions are **not** queued. `settleHand` sets `live.hand = null` first and then awaits wallet credits | A new hand must not start until settlement credits are done | A concurrent `buyIn` -> `maybeStartHand` can start the next hand and read wallet balances before the previous credits land | `rummy.service.ts:531-573,392-398` | none | none | **Unverified** (needs an integration test with a database) |
| R-27 | Private state | `publicPlayerView` returns a hand only for the viewer (or for everyone once ended); others get `cardCount`. Stacks of others are hidden. The closed deck is exposed as a count only; only the top discard is exposed | No other player's cards, no deck order | No leak found in REST (`GET /rummy/tables/:id`) or socket payloads. `action_applied` and `hand_ended` carry no cards. `table_state` events are per-socket and sealed | `:580`; service `:604-660`; gateway `:107-132` | none | "publicPlayerView (private cards)" | Verified by test + reading |
| R-28 | Authorisation and limits | REST: JWT guard + `@RequiresGame`. Socket: JWT verified once at connect; actions are authorised by "is this user in the hand". No rate limit anywhere in rummy | Re-check session on sensitive events; throttle actions | See section 5 | `rummy.gateway.ts:64-87,164-192` | none | none | **Bug, open** |
| R-29 | History | A hand row stores table, number, status, winner, times. No per-player points, no actions, no final hands | Auditable game history | Nothing to replay or dispute. Admin lists hand rows only | `contract.prisma:448`; `rummy.repository.ts:117-158` | No history page possible beyond winner | none | **Bug, open** (feature gap) |
| R-30 | Restart recovery | Hand state lives in memory. On boot `rehydrate` cancels running hands and refunds outstanding reserves | Recover or refund safely | Safe (refund), but every in-flight hand is lost and a second app instance would not see the first one's hands | `rummy.service.ts:81-92,576-590` | Players see the hand vanish | none | Verified by reading |

## 4. API and realtime gap analysis (Rummy)

| Brief item | Existing | Gap |
|---|---|---|
| Lobby / table list | `GET /rummy/tables` (name, pointValue, min/max buy-in, maxSeats, seated, seatsFree, status). `GET /lobby/overview` counts | No filtering/sorting server-side; no "variant" or "game type" field (only one variant exists) |
| Table details | `GET /rummy/tables/:id` returns seats (hand only for the viewer) and `hand` info (phase, closed deck size, discard top, acting seat, turn timer, `serverNow`) | Does not return players' cumulative points, drop status history, recent actions, or the full discard pile |
| Join / take seat | `POST /rummy/tables/:id/buy-in` (optional `seatIndex`) | Seat choice works; the client always uses the first free seat. `maxBuyIn` unenforced (R-22) |
| Leave table | `POST /rummy/tables/:id/cash-out?force=1` | Mid-hand leave is a drop with a penalty; there is no "leave after this hand" |
| Current game state / reconnect | `GET /rummy/tables/:id`, socket `request_state` / `join_table` | No version number; no explicit "reconnected" event |
| Player actions | **Socket only**: `action` with `draw_closed`, `draw_open`, `discard`, `declare`, `drop` | No REST endpoint, no idempotency key. `RummyActionDto` exists but is **never used** for validation |
| Declare | Same socket action, `melds: string[][]` | No separate "show" and "confirm" steps; no arrange phase for the other players |
| Round result | `hand_ended` event with winner and per-loser raw/capped points and loss | Not persisted (R-29) |
| Score information | In the `hand_ended` payload only | No endpoint |
| Game history | Admin `GET .../hands` (hand rows) | No player-facing history; no per-hand detail |
| Events from the brief | Existing: `table_state` (refresh signal, content built per viewer), `hand_started`, `action_applied`, `hand_ended`, `error` | Missing: sequence numbers, player joined/left/disconnected, turn-changed, action-rejected as an event, private-state event, table-closed. Not added in this pass |

No endpoint in the brief's suggested list was created: the existing ones cover lobby, details, join and leave, and the missing pieces
(history, REST actions, versioned state) are design work for the next phase.

## 5. Security, race and performance findings

| # | Finding | Severity | Where |
|---|---|---|---|
| S-1 | **Chip minting** when a loser could not cover the points (fixed, R-20) | Critical | `rummy.engine.ts:482` |
| S-2 | Socket `action` messages are not validated: `type` is cast with `as`, `card` and `melds` are unchecked. Malformed `melds` (for example strings instead of arrays) throw inside the engine and are caught as a generic error, but no schema check exists | Medium | `rummy.gateway.ts:164-192` |
| S-3 | JWT verified only at connect. A user signed out everywhere, demoted or deactivated keeps an open socket and can keep acting (the REST guard rechecks freshly every 30 s) | Medium | `rummy.gateway.ts:64-87` |
| S-4 | Token accepted from the URL query string (`handshake.query.token`), which ends up in logs and proxies | Low | `rummy.gateway.ts:98` |
| S-5 | No rate limit on socket `action`, `join_table`, `request_state` or the REST buy-in / cash-out | Medium | whole module (limiter exists only in `auth`) |
| S-6 | `join_table` lets any authenticated user join any table room and receive `table_state`; private cards are not in that payload, so this is a privacy-neutral spectator ability, but there is no table-membership check | Low | `rummy.gateway.ts:134-152` |
| S-7 | Actions do not re-check the "game disabled" flag (intentional: finish hands in progress) but `join_table` / `request_state` do | Info | `rummy.gateway.ts` |
| S-8 | **Whole-wallet reserve** each hand; `maxBuyIn` ignored (R-22) | Medium | `rummy.service.ts:418` |
| S-9 | `settleHand` vs new hand start race (R-26) | Medium | `rummy.service.ts:531` |
| S-10 | Each `table_state` event makes **every socket in the room** call `buildTableState`, which reads the table and the seat list from the database again: cost grows with sockets x events | Low-Medium (perf) | `rummy.gateway.ts:107-120`, `rummy.service.ts:604` |
| S-11 | Hand state is process-local (`live` map): a second instance breaks the game, and a restart cancels hands | Medium (scalability) | `rummy.service.ts:61` |
| S-12 | In-flight actions cannot be audited: nothing is logged per action and no hand history exists | Medium | R-29 |

## 6. Frontend findings (for the redesign)

From `RummyTablePage.tsx` (about 1100 lines), `styles/rummy.css`, `lib/tableSession.ts`:

1. **Hand layout.** The hand is a bordered card in the page flow, not anchored to the bottom. Cards wrap (`flex-wrap`) at `min-width` 2.35 rem (2 rem under 640 px), so 14 cards take 2-3 rows on a phone; nothing is clipped, but the hand moves the page and pushes the discard and draw piles out of view.
2. **Card face.** Rank and suit only, small type. No joker rendering (no jokers exist), no highlight of a drawn card.
3. **Grouping.** Exactly **three fixed boxes** ("sequence boxes") plus a loose tray. A 13-card hand commonly needs four groups (3+3+3+4); the declare modal adds a fourth meld, but the table view does not.
4. **Drag and drop.** Native HTML5 `draggable`; this does not work on touch screens, so mobile players cannot arrange cards by dragging. Tapping selects a discard only.
5. **Declare modal.** Clicking an unassigned card always moves it into meld 1 (index 0). It allows 0 unassigned cards (14 grouped), which the server rejects ("Must meld exactly 13", R-14). No client-side meld validation, so every mistake is a round trip. The server will not penalise a wrong declaration (R-15), which is why this works at all.
6. **Piles.** Only the top discard and the closed-deck count are shown; players cannot review earlier discards. There is no action log (who drew from the open pile, who dropped, timeouts show only as a banner).
7. **Seats.** `seat.stackUsd` is hidden for others; card counts, `drew`, dropped and declared flags exist in the payload.
8. **Result.** The result banner uses `loss` and `cappedPoints`. After R-20 `loss` can be smaller than `cappedPoints x pointValue` when the stack was small; the text should say so.
9. **Leaving.** The seat is claimed on mount (the page buys in automatically) and force-cashed-out on unmount, so in-app navigation mid-hand is a drop with a 20/40 penalty and there is no confirmation (R-24). `window.confirm` exists only on the explicit leave button. No `beforeunload` handling.
10. **Connection.** `connected` state is tracked but the UI offers no reconnect or "waiting for server" state beyond an error string.

## 7. Tests

`src/rummy/rummy.engine.test.ts` (new): **53 tests pass, 6 `it.todo` markers**, no database, deterministic fixtures. Run:

```
npx vitest run src/rummy
```

Coverage: deck composition and shuffle; dealing for 2 and 3 players; ace-low/ace-high/wrap sequences; sets; declaration validity
(count, melds, pure sequence); turn, draw, discard, reshuffle and empty-deck validation; drops (first, middle, later-turn,
turn passing, wrap, last player wins); declare and settle (winner, point value, cap, chip conservation with a short stack and
with a dropper, invalid declarations changing nothing); timeout skip and its fallback; private-state view.

`it.fails("deals a legal opening to 4 players")` documents R-03: the suite stays green while the bug exists and the test
starts failing (telling you to remove `.fails`) when it is fixed. The `CURRENT:` tests pin today's behaviour for R-09 and R-10
so that a later rule change is a deliberate edit. `it.todo` items: jokers, second deck, second-sequence rule, invalid
declaration penalty, loser arrangement, auto-drop after repeated timeouts.

Verified that the new tests detect the fixed bugs: run against the original engine, 9 tests fail (A-high, later-turn drop,
turn after a drop, both chip-conservation cases, plus the assertions on the new `hasDrawn` field).

Not covered (needs a database or sockets): the settle/start race (R-26), seat and buy-in persistence, socket delivery,
reconnection, restart recovery, multi-client privacy end to end.

## 8. Files changed

| File | Change |
|---|---|
| `src/rummy/rummy.engine.ts` | `nextSeat` fix; Q-K-A in `isPureSequence`; `hasDrawn` + exported `dropPenaltyFor`; chip-conservation cap in `finishHand` |
| `src/rummy/rummy.service.ts` | `cashOut` uses `dropPenaltyFor` instead of its own `drew ? 40 : 20` (one line plus the import) |
| `src/rummy/rummy.engine.test.ts` | new |
| `docs/game-redesign/rummy-rules-audit.md` | new (this file) |

`tsc --noEmit` shows `RummyActionResult` narrowing errors in `rummy.service.ts` (`handOver`/`result` after reassigning the
result in `handleTimeout`); they were present before this pass and do not affect the `tsdown` build. No new type errors from
these changes.
