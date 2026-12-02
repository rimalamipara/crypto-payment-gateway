# Poker rules audit

Scope: `src/poker/*` in this repo, checked against `POKER_RULES_SPEC.md`, with a read-only look at the player app
(`crypto-payment-user`: `PokerTablePage.tsx`, `PokerLobbyPage.tsx`, `lib/types.ts`). Wallet, payment and buy-in/cash-out
code was read but not changed.

## 1. Variant

- **What runs in production: No-Limit Texas Hold'em, cash game, 2-9 players.** The service calls `startHand` without a
  `variant` (`poker.service.ts` ~line 795), the table model and DTOs have no variant field, and burn cards use the engine
  default (on).
- **Omaha (high) exists in the engine** (`poker.engine.ts` `holeCount`, `poker.eval.ts` `evaluateOmaha`) and is tested, but nothing
  can start an Omaha hand. It stays disabled; do not expose it without adding a table-level variant and a lobby label.
- Everything else (Pot-Limit, Fixed-Limit, Omaha Hi-Lo, antes, straddles, run-it-twice) is out of scope per the spec and is not implemented.
- Ambiguity: the spec says the moving-button and dead-button rules are `[CONFIG]`. The service has no such config and uses a moving button
  (see B2).

## 2. How each row was verified

| Status | Meaning |
|---|---|
| Verified by test | A pure unit test exercises it (existing `poker.engine.test.ts` or new `poker.rules.audit.test.ts`). |
| Verified by reading | Read in code; cannot be unit-tested without a database or sockets. |
| Bug (fixed) | A test proved it wrong on the original code; fixed minimally; test kept. |
| Needs decision | Deviates from the spec or the brief, but the right answer is a product/money choice. Code not changed. |
| Gap | Missing capability, not a wrong rule. |

Test files: `src/poker/poker.engine.test.ts` (existing, T1-T23-lite) and `src/poker/poker.rules.audit.test.ts` (new, 47 tests). Test IDs
below refer to the section/title of those files.

## 3. Rule-by-rule

Columns: **Rule | Existing implementation | Expected | Problem | Correction | Backend location | Frontend impact | Unit test | Status**.

### 3.1 Deck, shuffle, dealing

| # | Rule | Existing implementation | Expected | Problem | Correction | Backend location | Frontend impact | Unit test | Status |
|---|---|---|---|---|---|---|---|---|---|
| D1 | 52-card deck, no jokers (§2.1) | `createDeck` from `RANKS` x `SUITS` | 52 unique | none | - | `poker.engine.ts:126` | none | engine.test "deck has 52 unique cards" | Verified by test |
| D2 | CSPRNG, unbiased Fisher-Yates (§2.2) | `randomBytes(4).readUInt32BE % (i+1)` | unbiased | modulo bias of about 1e-8 per swap (negligible, but the spec says unbiased) | `crypto.randomInt(i + 1)` (rejection sampling) | `poker.engine.ts:135-143` | none | audit A "permutation", "top card uniform" | Bug (fixed), negligible impact |
| D3 | Fresh deck per hand, order fixed, never reshuffled | deck shuffled in `startHand`, dealt by `pop()` | same | none | - | `poker.engine.ts:278` | none | audit A "no card dealt twice through a runout" | Verified by test |
| D4 | Deal one card at a time clockwise from the SB (§2.3) | round-robin from `sbSeat` | same | none (heads-up: SB is the button, so the button is dealt first, as the spec text says) | - | `poker.engine.ts:281-291` | none | audit A "deals one card at a time", "Omaha deals four" | Verified by test |
| D5 | Burn before flop/turn/river (§2.4) | `config.burnCards` default true; service passes no override | on by default | none | - | `poker.engine.ts:750-757` | none | audit A (burn runout) | Verified by test |
| D6 | No card twice; capacity <= 52 (§2.5, 2.6) | throws if `players*holes + 5 + burns > 52` | same | none | - | `poker.engine.ts:244-251` | none | audit A "capacity" (10 Omaha = 48, 11 = 52, 12 throws) | Verified by test |
| D7 | Hole cards only to the owner (§2.5) | `buildTableState` returns own cards only; `deck` never serialised | no leak | a hand-end reveal path exposed folded and uncontested hands (see H1) | see H1 | `poker.service.ts:1093`, `poker.engine.ts:1004` | seat cards for others stay hidden | audit H | Bug (fixed) |

### 3.2 Seats, button, blinds

| # | Rule | Existing implementation | Expected | Problem | Correction | Backend location | Frontend impact | Unit test | Status |
|---|---|---|---|---|---|---|---|---|---|
| B1 | First button random (§3.2) | `live.dealerSeat` starts at 0; service takes the next funded seat | random | deterministic first button; no fairness effect (cards are random) | none | `poker.service.ts:134,717-726` | none | - | Needs decision (cosmetic) |
| B2 | Dead button by default, moving button only if configured (§3.5) | service always moves the button to the next funded seat; engine supports a dead button but the service never passes one | dead button, or an explicit config | no config; behaviour differs from the spec default | none | `poker.service.ts:717-726` | none | engine.test T21 (engine only) | Needs decision |
| B3 | BB never posts twice in a row, none skipped (inv. 9) | follows from the moving button while the funded set is stable | same | not provable at service level when seats change (bust/leave/join) | none | service | none | - | Unverified (needs DB) |
| B4 | Heads-up: button is SB, acts first preflop and last after (§3.4) | `headsUp` branch; first actor = seat after BB | same | none | - | `poker.engine.ts:271-275,337-343,725` | none | engine.test T1 | Verified by test |
| B5 | 3 to 2 player transition (§3.6) | no memory of the previous BB | next BB poster posts BB | not implemented | none | engine/service | none | - | Needs decision |
| B6 | Blinds are live but not an "action" (§3.8, 5.9) | `postBlind`, then `actedThisStreet=false` | BB gets its option | none | - | `poker.engine.ts:323-335` | none | engine.test T2 | Verified by test |
| B7 | Short blind posts all-in; short BB keeps the full BB as the bet to call (§3.11, 5.10) | `postBlind` caps at stack; `currentBet = bigBlind` | same | none | - | `poker.engine.ts:345-362,327` | none | engine.test T10; audit B "short small blind", "both blinds all-in and UTG folds" | Verified by test |
| B8 | New/returning player waits for the BB or posts; missed blinds (§3.9, 3.10) | none: any funded seat is dealt in; leaving deletes the seat and rejoining is immediate | enforce | a player can leave before their blind and rejoin after it | none | `poker.service.ts:564-675` (`cashOut`), `buyInNow` | none | - | Needs decision |
| B9 | Both players all-in from the blinds goes straight to a runout (§13) | `startHand` leaves `actingSeat = null` and returns; no one can act, nothing deals | runout | the hand would sit forever (30 s timer is never armed when there is no actor) | not changed: `startHand` returns state only, so it cannot run the hand | `poker.engine.ts:337-343` | none | audit B `it.fails` "both players all-in from the blinds" | Bug (latent: needs a stack below the blinds; tables require minBuyIn) |
| B10 | A lone player who already matched is not prompted when opponents are all-in (§4.3) | after blinds, a BB who covers an all-in SB is still to act (check/raise) | no prompt | one pointless prompt (up to 30 s) | none | `poker.engine.ts:337-343` | seat shows a timer for no reason | - | Needs decision (low) |
| B11 | Dead button past the last occupied seat | `nextOccupiedSeat` started at index 0 instead of wrapping to seat 0 | first seat after the button | wrong SB/BB/first actor when the button seat is above every occupied seat | wrap index fixed | `poker.engine.ts:166-171` | none | audit B "dead button past the last occupied seat" | Bug (fixed); the service never passes a dead button, so this was latent |

### 3.3 Betting

| # | Rule | Existing implementation | Expected | Problem | Correction | Backend location | Frontend impact | Unit test | Status |
|---|---|---|---|---|---|---|---|---|---|
| T1 | Order of action (§5.1) | preflop: first can-act after BB; postflop: first can-act after the button | same | none | - | `poker.engine.ts:337,725` | none | engine.test T1, T21 | Verified by test |
| T2 | Min bet = 1 BB; all-in for less allowed (§5.3, 5.8) | `bet` checked against `minBet`; opening all-in under a BB does not change `lastFullRaiseSize` | same | none | - | `poker.engine.ts:509-514,546-552` | UI should use `legal.minBet` | audit C "bet below one big blind", "opening all-in below one big blind" | Verified by test |
| T3 | Min raise = last full raise (§5.5) | `minRaiseTo = currentBet + lastFullRaiseSize` | same | none | - | `poker.engine.ts:429,546` | UI uses `legal.minRaiseTo` | engine.test T3 | Verified by test |
| T4 | Max = stack, over-size capped to all-in (§5.4, 5.14) | clamp to `stack + betStreet` | same | none | - | `poker.engine.ts:535-536` | none | audit C "amount above the stack is capped" | Verified by test |
| T5 | Incomplete all-in raise: no reopen, accumulates (§5.7) | `betLevelWhenLastActed` + `mayRaise` | same | none | - | `poker.engine.ts:364-371` | UI hides Raise via `legal.actions` | engine.test T4, T5, T6; audit C "stack between the call and a full raise" | Verified by test |
| T6 | BB option / SB complete (§5.9) | round needs everyone to have acted | same | none | - | `poker.engine.ts:624-638` | none | engine.test T2 | Verified by test |
| T7 | Round termination (§5.11) | `bettingRoundComplete`, `finishStreetOrShowdown` | always terminates | none found | - | `poker.engine.ts:624-731` | none | audit I fuzz (3,000 hands, no hang) | Verified by test |
| T8 | Legal action list is exact | `legalActions` | every listed action is accepted; none other | none found | - | `poker.engine.ts:371-439` | UI renders from this list | audit I fuzz asserts every legal action is accepted | Verified by test |
| T9 | Fold when check is free is rejected by default (§5.2) | `allowFoldWhenCheck` false | same | none | - | `poker.engine.ts:392-393,467` | none | audit C "check is illegal facing a bet; fold is illegal when check is free" | Verified by test |
| T10 | A call for at least the stack becomes an all-in call (§5.14) | `call` is not in the legal list when stack <= to-call, so it was rejected as "Illegal action: call" | convert | rejected a legitimate client message | convert to `all_in` | `poker.engine.ts:463-470` | UI already sends `all_in` | audit C "a call for at least the whole stack" | Bug (fixed) |
| T11 | Server input validation (§5.14) | engine trusted `amount`; the socket handler passes the raw body; the HTTP `ValidationPipe` does not apply to gateways | reject non-numbers | a string such as `"abc"` became `NaN` and poisoned a stack and the pot; `"1e999"` became an all-in | reject non-finite / non-number in the engine and in the gateway | `poker.engine.ts:459-462`, `poker.gateway.ts:182-185` | none | audit C "rejects non-finite and non-numeric amounts without touching the state" | Bug (fixed) |
| T12 | Out-of-turn / duplicate / stale actions (§5.14, 11.4) | turn check only; no hand id, no sequence number, no idempotency key | reject by hand id + sequence | a retried action is only rejected if the turn has moved on; if the same player is to act again (next street) a delayed duplicate would apply | none | `poker.service.ts:857-903`, `poker.gateway.ts:166` | would need to send `handId`/`seq` | audit C "rejects out-of-turn, unknown players and a second action in a row" (engine only) | Gap (see section 5) |
| T13 | Uncalled bet returned before pots (§5.12) | `returnUncalledBets` | highest minus second-highest | none | - | `poker.engine.ts:765-775` | none | engine.test T9; audit C "bet called all-in for less"; fuzz | Verified by test |
| T14 | Fold of a player who is not to act (mid-hand leave) must not skip the current actor | `forceFold` always advanced the action seat past the current actor | actor unchanged | the player whose turn it was lost it (their 30 s timer is also re-armed for the wrong player) | `advanceAfterAction(state, !wasActing)` | `poker.engine.ts:578-601,641-660` | table highlights the wrong actor after a leave | audit D (2 tests) | Bug (fixed) |

### 3.4 Pots, showdown, rake

| # | Rule | Existing implementation | Expected | Problem | Correction | Backend location | Frontend impact | Unit test | Status |
|---|---|---|---|---|---|---|---|---|---|
| P1 | Side pots (§6.3) | `buildSidePots` | spec algorithm, merged | none | - | `poker.engine.ts:785-826` | none | engine.test T7, T8; audit E (3,000 random contribution sets: sums, eligibility, folded never eligible) | Verified by test |
| P2 | Single-eligible pot is awarded without comparison (§6.6) | explicit branch | same | none | - | `poker.engine.ts:891-899` | none | fuzz | Verified by test |
| P3 | Split pots, odd chip clockwise from the button (§8.5-8.7) | per pot; smallest unit is 1 cent | same | none | - | `poker.engine.ts:901-933` | none | engine.test T11; audit E "three all-ins that all tie" | Verified by test |
| P4 | Nobody wins more than they contributed from any opponent (inv. 6) | follows from P1 | same | none | - | - | none | audit I fuzz asserts it for every winner | Verified by test |
| P5 | Chip conservation (inv. 1, 2) | every amount rounded to cents after each step | stacks + pots + rake constant | stored as USD floats rounded to cents, not integer cents as §1 asks; no drift seen | none | `poker.engine.ts:112-122` | none | audit I fuzz, 3,000 hands, tolerance 0.005 | Verified by test (representation differs from the spec) |
| P6 | All-in runout deals through with no prompts (§4.2, 4.3) | `finishStreetOrShowdown` loop | same | none | - | `poker.engine.ts:688-714` | none | engine.test T20 | Verified by test |
| P7 | Showdown order and mucking (§8.2, 8.3) | no show-order logic; cards speak; no hands are ever sent to players (see H1, section 5) | last aggressor shows first; losers may muck | no way to display a showdown | none | `poker.service.ts:905-984` | Showdown screen has no data | - | Gap |
| P8 | Hand history record (§8.8) | `PokerHand`, `PokerHandPlayer`, `PokerAction` rows | board, shown hands, pots, winners, rake | players get only a summary row; no pots/actions/showdown per hand | none | `poker.service.ts:1371-1400` | History page limited | - | Gap |
| P9 | Rake: capped, no flop no drop, not on uncalled bets (§10.10) | `computeRake` | same | none for these | - | `poker.engine.ts:857-870` | none | audit F | Verified by test |
| P10 | Rake: round down to the unit (§10.10) | rounds to nearest cent (5% of 1.10 = 6 cents, spec says 5) | floor | up to half a cent more per hand taken | not changed (house revenue) | `poker.engine.ts:863` | none | audit F `it.fails` "rounds the rake down" | Needs decision |
| P11 | Rake on a hand that reaches the flop and then ends by folds (T9) | `awardUncontested` always passes `contested=false` so no rake | rake if the flop was seen | uncontested post-flop pots are never raked | not changed (house revenue) | `poker.engine.ts:829-855` | none | audit F "[decision] a post-flop fold-out is not raked today" | Needs decision |

### 3.5 Hand evaluation

| # | Rule | Existing implementation | Expected | Problem | Correction | Backend location | Frontend impact | Unit test | Status |
|---|---|---|---|---|---|---|---|---|---|
| E1 | Categories, wheel, steel wheel, kickers, ties (§7) | `scoreFive` + `compareHands` | spec table | none found | - | `poker.eval.ts:50-143` | none | engine.test T12-T15; audit G (8 hand-picked cases) | Verified by test |
| E2 | Hold'em: best five of seven incl. playing the board (§7.4) | `combinations(cards, 5)` | same | none | - | `poker.eval.ts:146-160` | none | audit G (three pairs, two trips, seven suited); engine.test T13 | Verified by test |
| E3 | Omaha: exactly 2 hole + 3 board (§7.5, 7.6) | nested combinations | same | none (engine only; not reachable in production) | - | `poker.eval.ts:166-181` | none | engine.test T16-T19; audit G "Omaha flush needs two suited hole cards" | Verified by test |
| E4 | Evaluator cross-check against a brute-force reference (T23) | existing "T23-lite" compared the evaluator with itself (`referenceEvaluate` calls `evaluateBestHand`) | independent reference | the old check could not fail | added an independently written reference (counts + straight scan) | `poker.engine.test.ts:602`, `poker.eval.ts:193` | none | audit G "matches an independent brute-force evaluator": 4,000 Hold'em + 1,500 Omaha showdowns, rank and ordering equal | Verified by test |

### 3.6 Table, session and time

| # | Rule | Existing implementation | Expected | Problem | Correction | Backend location | Frontend impact | Unit test | Status |
|---|---|---|---|---|---|---|---|---|---|
| C1 | Buy-in range and table stakes (§10.1, 10.2) | the stack at every hand start is the player's **entire wallet balance**; `BuyInDto.amountUsd` is not used for the stack and `maxBuyIn` is stored and shown but never enforced; `minBuyIn` is checked | stack within min..max, fixed for the hand | no stack cap: a $10k wallet sits at a $0.05/$0.10 table | not changed (money flow; the brief asks for no new real-money behaviour) | `poker.service.ts:342-365,686-714` | UI shows no stack caps | - | Needs decision |
| C2 | Sit out after timeouts / disconnect (§10.6, 11.1-11.2, `[CONFIG]`) | timeout folds, nothing else; `handleDisconnect` is a no-op; the seat stays | sit out after N timeouts or on disconnect | a closed tab or crash leaves the player seated, posting blinds and folding every hand; the page cleanup cash-out only runs on a clean unmount | none | `poker.gateway.ts:90`, `poker.service.ts:250-275` | no AFK state shown | - | Needs decision (High) |
| C3 | Timeout: check if free, else fold (§11.1) | `timeoutAction`; 30 s (`TURN_TIMEOUT_MS`), no time bank | same | none | - | `poker.engine.ts:994-1002`, `poker.constants.ts:23`, `poker.service.ts:250-275` | `turnEndsAt` + `serverNow` already sent | audit C "timeoutAction" | Verified by test |
| C4 | Leave mid-hand (§10.7) | acting: fold through `applyPlayerAction`; not acting: `forceFold`; all-in: stays and is credited at settle | same | see T14 | see T14 | `poker.service.ts:564-675` | none | audit D | Bug (fixed) via T14 |
| C5 | Server crash recovery (§11.5) | on boot: finish `settling`, finish `cancelling`, cancel orphan `active` hands and refund (option b of the spec) | same | none found | - | `poker.service.ts:127-170,1224-1332` | none | DB suite `poker.orphan-sweep.test.ts`, not run here | Verified by reading |
| C6 | Concurrency (§11.4) | engine mutations are synchronous on in-memory state; start-hand and buy-in are serialised per table (`oneAtATime`); `settleHand` claims the DB status before paying | one action at a time | `applyPlayerAction` is not serialised across its `await`s, so two players' `createAction` rows can be written out of order; state itself cannot interleave | none | `poker.service.ts:857-903`, `common/one-at-a-time.ts` | none | - | Verified by reading (medium) |
| C7 | Single instance | live hands exist only in process memory; `oneAtATime` is in-process | - | a second API instance would diverge (already noted in `one-at-a-time.ts`) | none | `poker.service.ts:92-100` | none | - | Verified by reading |

### 3.7 Privacy

| # | Rule | Existing implementation | Expected | Problem | Correction | Backend location | Frontend impact | Unit test | Status |
|---|---|---|---|---|---|---|---|---|---|
| H1 | Folded hands are mucked; a hand won by folds is not shown (§4.1, 8.3) | `buildTableState` set `handOver` when the hand reached `street = "showdown"`, and `publicPlayerView` then returned **every** player's hole cards | only non-folded players at a contested showdown | for the short window between the last action and `settleHand` detaching the hand (it awaits `createAction` and `claimHandStatus` first), any `table_state` built in that window leaked folded players' and the uncontested winner's cards to all viewers | `publicPlayerView` never reveals a folded hand; the service passes `handOver` only when 2+ non-folded players remain | `poker.service.ts:1093`, `poker.engine.ts:1004-1021` | none today (clients never get showdown cards, see P7) | audit H (2 tests) | Bug (fixed): narrow race, real leak |
| H2 | Others' stacks are hidden | `stackUsd` is `null` for everyone but the viewer | normal poker shows stacks | stacks are wallet balances here; hiding them means the table cannot show chip counts | none | `poker.service.ts:1102` | UI cannot render stacks for other seats | audit H "never another player's stack" | Needs decision |
| H3 | Admin hand detail includes all hole cards | `adminHandDetail`, under `@Roles(ADMIN)` | admin only | none | - | `poker-admin.controller.ts:30,92` | none | - | Verified by reading |

## 4. Defects fixed

All have a test that fails on the original code (confirmed by running the new tests against `git show HEAD:src/poker/poker.engine.ts`).

| Fix | File:line | Test |
|---|---|---|
| Fold of a non-acting player no longer skips the current actor | `poker.engine.ts:578-601, 641-660` | audit D |
| Non-finite / non-numeric `amount` rejected (engine and socket handler) | `poker.engine.ts:459-462`, `poker.gateway.ts:182-185` | audit C |
| Call for at least the stack is accepted as an all-in call | `poker.engine.ts:463-470` | audit C |
| Dead-button seat search wraps correctly | `poker.engine.ts:166-171` | audit B |
| Folded and uncontested hands are never revealed | `poker.engine.ts:1004-1021`, `poker.service.ts:1093` | audit H |
| Shuffle uses `randomInt` (no modulo bias) | `poker.engine.ts:9,135-143` | audit A |

Nothing in the wallet, payment or buy-in/cash-out code was changed.

## 5. API and realtime gap analysis (poker)

**Existing**

- REST (`/poker`): `GET stakes`, `GET tables`, `POST join` (quick sit by blinds), `GET tables/:id`, `POST tables/:id/buy-in` (takes `seatIndex`), `POST tables/:id/cash-out?force=1`, `GET hands/mine`, `GET stats/me`.
- Admin (`/admin/poker`, admin role): tables list/create/update, freeze/unfreeze, force-end, hands list/detail, player stats, overview.
- Socket namespace `/poker` (JWT in handshake): messages `join_table`, `leave_table`, `action`, `request_state`; events `table_state` (built per socket, sealed), `hand_started`, `action_applied`, `hand_ended`, `error`.
- Reconnect: `join_table` / `request_state` returns the viewer's own cards, legal actions, `turnEndsAt` and `serverNow`.

**Missing against the brief (not duplicates of anything above; not implemented in this audit)**

1. **Idempotency and stale-action protection:** no hand id, version or sequence number in `table_state` or in `action`; no client action id. Add `version` to the state, accept `expectedVersion` + `clientActionId` on `action`, reject stale or repeated ones (spec 11.4).
2. **Showdown data:** `hand_ended` carries winners, pot, rake and board only. Add the shown hands of the non-folded players at a contested showdown, with hand names and the per-pot results.
3. **Per-hand history for players:** `GET /poker/hands/:id` (participants only): board, pots, actions, shown hands. Today `hands/mine` returns summary rows.
4. **Seat view:** last action, sitting-out flag, optionally public stacks (decision H2).
5. **Presence events:** no `player joined/left/disconnected` events; `action_applied` reports the requested amount (0 for a call), not the chips applied.
6. **Sit out / return** toggle, and automatic sit-out after N timeouts or on disconnect (decision C2).
7. **Actions only over the socket:** no REST fallback if the socket drops mid-action.
8. **Variant:** a table-level variant field before Omaha is exposed.

## 6. Security, race and performance findings

| Severity | Finding | Where |
|---|---|---|
| High | AFK / closed-tab players stay seated, post blinds and time out every hand (C2). With wallet-sized stacks the loss is unbounded. | `poker.gateway.ts:90`, `poker.service.ts:250-275` |
| High (fixed) | `amount` from the socket was unvalidated; `NaN` reached stacks and the pot (T11). | `poker.gateway.ts:166-200` |
| Medium (fixed) | Folded / uncontested hole cards could be read in the pre-settle window (H1). | `poker.service.ts:1093` |
| Medium | No rate limit on socket `action`, `request_state` or `join_table`, nor on poker REST routes (the repo's `common/rate-limit.ts` is used by auth only). | `poker.gateway.ts`, `poker.controller.ts` |
| Medium | No action sequence / idempotency (T12). | `poker.service.ts:857` |
| Medium | Stack = whole wallet, `maxBuyIn` unenforced (C1). | `poker.service.ts:686-714` |
| Low | Persisted action order can interleave across `await`s (C6). | `poker.service.ts:857-903` |
| Low | Socket CORS is `origin: true` with credentials; auth is by token in the handshake, not a cookie, so this is not exploitable today. | `poker.gateway.ts:30-33` |
| Perf | `buildTableState` runs once per socket per event (`fetchSockets` loop, each with 2-3 queries). Fine at small tables; grows with spectators. | `poker.gateway.ts:108-120` |

## 7. Test report

- `npx vitest run src/poker/poker.engine.test.ts src/poker/poker.rules.audit.test.ts src/poker/poker.money.hardening.test.ts`: **78 passed**, 0 failed. The 47 new tests include a seeded fuzz of 3,000 hands (2,000 Hold'em and 1,000 Omaha, 2-9 players, short and deep stacks, with burns on and off) asserting the section 12 invariants after every action, and a brute-force evaluator comparison (4,000 Hold'em, 1,500 Omaha).
- Two `it.fails` tests record open decisions (B9 stuck hand, P10 rake rounding). They pass today and will start failing, on purpose, once the behaviour is fixed.
- **Not run on purpose:** `poker.money.e2e.test.ts`, `poker.seat.integration.test.ts`, `poker.orphan-sweep.test.ts`. They need `DATABASE_URL` and move wallet balances, and this task must not touch money flows or a shared database. One full `vitest run src/poker` attempt hung for minutes and was stopped; nothing was written.
- `tsc --noEmit` reports no errors in the poker source or in `poker.rules.audit.test.ts`. It reports 4 existing errors in test files this task did not change (`poker.engine.test.ts:645-647`, `poker.money.e2e.test.ts:206`).
- Not tested: sockets and multi-client sessions (needs a running server and a database), the lobby and table UI, and reconnection under load.
