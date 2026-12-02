# Teen Patti rules audit

Scope: `src/teen-patti/*` in this repo, plus a read-only look at the player app
(`crypto-payment-user/src/pages/TeenPattiTablePage.tsx`, `lib/types.ts`,
`lib/tableSession.ts`). Wallet, payment and finance code was read but not changed,
and no money feature was added or activated.

Tests: `teen-patti.engine.test.ts` (30, existing) and
`teen-patti.rules.audit.test.ts` (30, new). Run `npx vitest run src/teen-patti`.
All 60 pass.

Status key: **Test** = proven by a passing test; **Read** = checked by reading code;
**Bug** = defect found; **Decision** = product must choose; **Unverified** = not
exercised (needs a database or live sockets).

## 1. The variant that is implemented

"Octro-style classic, limited tables" (the engine comment says so). From the code:

| Item | Implemented |
|---|---|
| Players | 2 to `maxSeats` per table (DTO allows 2 to 9, default 5) |
| Deck | One standard 52-card deck, no jokers, no wild cards |
| Hand | 3 cards each |
| Ranking (best to worst) | Trail, Pure Sequence, Sequence, Color, Pair, High Card |
| Sequences | A-K-Q highest, A-2-3 second highest, then K-Q-J down to 4-3-2. K-A-2 does not wrap |
| Boot | Collected from every player who can afford it before the deal. Others sit the hand out |
| Betting | `blind` (unseen, 1x stake), `chaal` (seen, 2x stake), `raise` (doubles the stake: blind 2x, seen 4x), `see` (free, keeps your turn), `pack`, `show` |
| Blind limit | At most 4 blind bets, then the player must see (the boot does not count) |
| Limits | Max chaal 128x boot (stake capped at 64x boot); pot limit 1024x boot forces a show of everyone left |
| Show | Only when exactly 2 players remain. The player on turn pays 1x (blind) or 2x (seen) the stake |
| Sideshow | **Not implemented** and never offered |
| Rake | None. The whole pot goes to the winner |
| Turn timer | 30 seconds, then the player packs |
| Muflis / lowball / joker variants | Not implemented |

Ambiguity: none about which variant, but several details are choices the product
has not written down (see "Needs product decision").

## 2. Rule table

| # | Rule | Existing implementation | Expected | Problem | Correction | Backend location | Frontend impact | Unit test | Status |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Deck | 52 distinct cards | Same | None | None | engine.ts:15 | None | audit: "52 distinct cards" | Test |
| 2 | Shuffle RNG | Fisher-Yates using `crypto.randomBytes(4) % (i+1)` | Cryptographically secure, unbiased | Modulo bias is about 1e-8 (2^32 mod 52 = 48). Not exploitable | None needed. Rejection sampling would remove it | engine.ts:25 | None | audit: input untouched, permutation, 10k-shuffle top-card spread | Test + Read |
| 3 | Dealing | 3 cards per player popped from the shuffled deck, no duplicates | Same | None | None | engine.ts:236 | None | audit: 9 distinct cards for 3 players | Test |
| 4 | Boot | Collected from each eligible player, recorded in history | Same | Players short of the boot are silently left out; the client gets no "sitting out" signal | Surface a sit-out state in `table_state` | engine.ts:216, 252 | Seat shows nothing for a left-out player | audit: collects one boot, leaves out short stack, needs 2 | Test |
| 5 | First to act | Next occupied seat after the dealer; lowest seat if the dealer is not seated | Same | None | None | engine.ts:261 | None | audit: 3 cases | Test |
| 6 | Dealer rotation | Next funded seat each hand | Same | None | None | service.ts:346-353 | No dealer button is sent to the client | none (needs DB) | Read |
| 7 | Card privacy | Own cards only after `see`; others always `null`; others' stack `null` | Same | None found. REST and socket both go through `buildTableState` | None | engine.ts:514, service.ts:523 | None | audit: privacy group (3 tests) | Test |
| 8 | Reveal at end | `hand_ended.reveals` holds only players who did not pack; empty for an uncontested win | Same | None. `publicPlayerView(..., handOver=true)` would reveal everyone, but the service always passes `false` | Remove the `handOver` parameter or document it as unused | engine.ts:514, service.ts:529 | Frontend receives `reveals` but only prints a text message; opponents' cards are never drawn | audit: reveals exclude packed players | Test |
| 9 | Blind play | Blind pays 1x stake; after 4 blind bets must see | Same | None | None | engine.ts:299 | Show a "must see" hint | existing + audit "raise also withheld" | Test |
| 10 | Seen play | Chaal pays 2x stake | Same | None | None | engine.ts:295 | None | existing | Test |
| 11 | Raise | Doubles the stake; blind pays 2x, seen 4x; capped at stake x2 <= 64x boot | Same | None | None | engine.ts:296, 377 | Raise button shows cost | existing | Test |
| 12 | See out of turn | Rejected: `Not your turn` | Many tables let a blind player look at any time | Product limit, not an engine error | Decision | engine.ts:340 | A blind player must wait for their turn to look | audit: "does not let you look out of turn" | Decision |
| 13 | Pack | Folds; turn passes; one player left wins | Same | None | None | engine.ts:348 | None | existing + audit | Test |
| 14 | Show | Only with 2 players; payer is the player on turn | Same | Tie handling is a house choice (rule 18) | Decision | engine.ts:361 | None | existing + audit (cost, turn, not with 3) | Test |
| 15 | Sideshow | Not supported; unknown actions return `Illegal action` | Do not expose controls for unsupported variants | None | None | engine.ts:344 | Do not add a Sideshow button | audit: never offered, rejected | Test |
| 16 | Turn order | Seat order, skipping packed players, wraps | Same | None | None | engine.ts:424 | None | existing | Test |
| 17 | Hand ranking | See section 1; trail 2-2-2 beats pure sequence A-K-Q | Same | None | None | engine.ts:83 | None | existing (7 ranking tests) | Test |
| 18 | Tie on show or pot limit | Equal hands split the pot, remainder cents to the last winner | Varies by house: some give the tie to the player who did not ask for the show | Not a code error | Decision | engine.ts:473 | Result screen must show splits | existing + audit (3-way tie to the cent) | Decision |
| 19 | Pot and bet limits | Pot limit forces a showdown of everyone left; stake cap blocks raises | Same | None | None | engine.ts:380 | None | existing + audit | Test |
| 20 | Short stack | No partial calls. With 3+ players a short player is auto-packed. Heads-up a short player can still `show` (all-in) and the uncalled excess is returned | Same | No side pots. A short player in a 3+ hand is packed and loses their bets | Decision (side pots) | engine.ts:415, 436 | None | existing | Test |
| 21 | Turn expiry | 30 s timer, then `pack` | Same | A seen or unseen player who is away loses a boot every hand and is never sat out | Add a sit-out after N timeouts | service.ts:115, engine.ts:505 | No away/sit-out indicator | existing + audit (heads-up timeout pays other player) | Test + Decision |
| 22 | Leaving mid-hand (cash-out) | Leaver is packed and their stack returned | Hand must still finish | **Bug (fixed):** when the leaver was not on turn the service set `packed = true` directly. Heads-up, the other player was then alone in a hand that never ended; if they packed, zero players were active, the turn sat on a packed seat and every timeout failed with "Already packed" until an admin force-ended it | New `forcePack` in the engine; `cashOut` now calls it through `forcePackNow` and settles a finished hand | engine.ts:393; service.ts:257-260, 303 | None | audit: 4 `forcePack` tests | Test (engine), Unverified (service wiring needs DB) |
| 23 | Hand completion and next hand | Hand is detached before settling, wallet credited, next hand after 1.5 s | Same | None | None | service.ts:462, 505 | None | none (needs DB) | Read |
| 24 | Money conservation | Pot paid in full, cents split without loss | Same | None | None | engine.ts:473 | None | existing fuzz (thousands of hands) + audit | Test |
| 25 | Duplicate or stale actions | Engine rejects out-of-turn and illegal actions | Retries must not double-apply | No idempotency key and no hand or turn id on actions. A delayed click can land on the next hand if that player acts first | Send `handId` and an action sequence number; reject mismatches | gateway.ts:166, service.ts:428 | Client must send them | none | Bug (low) |
| 26 | Concurrency | Engine state changes are synchronous; `settleHand` detaches the hand first; joins and starts are serialised per table | Same | `applyPlayerAction` itself is not serialised per table, but the sync engine plus detach-first makes double settlement unlikely | Optionally wrap in `oneAtATime` | service.ts:62, 462 | None | none (needs concurrency harness) | Read |
| 27 | Restart recovery | On start, any active hand is cancelled and refunded | Same | In-hand state is not persisted | Acceptable | service.ts:81 | Players see their hand vanish | none | Read |

## 3. Needs product decision (code left unchanged)

1. **Tie on a show:** split (current) or give to the player who did not request it.
2. **Looking at cards out of turn:** currently not allowed.
3. **Side pots:** a short stack in a 3+ player hand is folded and forfeits what it bet.
4. **Away players:** after repeated timeouts, sit the player out instead of charging a boot each hand.
5. **Sideshow:** not part of this variant. Leave it off unless the product adds it.

## 4. API and realtime gap analysis (Teen Patti)

Existing REST: `GET /teen-patti/tables`, `GET /teen-patti/tables/:id`,
`POST /teen-patti/tables/:id/buy-in`, `POST /teen-patti/tables/:id/cash-out`.
Admin: list, create, update, freeze, unfreeze, force-end, hands, overview.
Existing socket (`/teen-patti`): `join_table`, `leave_table`, `action`,
`request_state`; server events `table_state`, `hand_started`, `action_applied`,
`hand_ended`, `error`.

| Brief item | Status |
|---|---|
| Lobby, table list, table detail, join, leave | Exists (buy-in is the join; cash-out is the leave). Do not duplicate |
| Player action (blind, chaal, pack, show) | Exists on the socket only. `TpActionDto` exists but is never used, and its Swagger enum omits `raise`. No REST action endpoint. Not needed unless the client wants a fallback |
| Sideshow | Not supported by the variant |
| Game history for a player | **Missing.** Only admin `hands`. `updateHand` stores status, pot, winner and end time; it does not store cards, actions or the winner list (only the first winner, so split pots lose information) |
| Round result | Only as the transient `hand_ended` event. Not in REST state, so a reconnecting client misses it |
| Reconnection | State is re-sent on `join_table` and `request_state`. No sequence numbers, so ordering relies on socket order |
| Events named in the brief (`table.snapshot`, `game.turn.changed`, ...) | Existing names differ (`table_state`, `action_applied`...). Keep them for compatibility; add a version field rather than renaming |
| `handId` and `seq` on actions | Missing (rule 25) |
| Dealer, sit-out, away, connected status in state | Missing |

## 5. Security, race and performance findings

- **Socket auth is signature-only.** `handleConnection` verifies the JWT but does not run the live-session check that `JwtAuthGuard` does (deactivated user, signed out everywhere). A revoked token keeps working on the socket until it expires. (gateway.ts:65-88)
- **Token in query string** is accepted as a fallback and would appear in access logs. Prefer the `auth` handshake field. (gateway.ts:94-102)
- **CORS** is `origin: true, credentials: true` on the namespace. (gateway.ts:30)
- **No action validation or rate limit on the socket path.** `body.action` is not checked against `TpActionDto`; the engine's legal list rejects bad values, so this is hardening, not an exploit. No per-user throttle on `action`.
- **Any authenticated user can join a table's room** and receive `action_applied`, `hand_started` and `hand_ended` for it (no private data in them). Per-viewer `table_state` is built separately, so no card leak.
- **`maxBuyIn` is never enforced.** The buy-in clamps to the wallet balance and checks only the minimum. (service.ts:185-195)
- **Whole wallet is the stack.** At hand start each funded player's entire balance is moved into the hand. This is existing money behaviour and was not changed. It is also why simply opening a table page seats the player with their whole wallet.
- **Performance:** every `table_state` refresh rebuilds the state once per socket in the room and queries the database each time. Fine at current scale; cache per table if rooms grow.
- **Frontend:** the table page shows winners as "User #id" and never draws the showdown cards it receives in `reveals`; there is no result screen. Opponents' stacks are `null` (by design) so seats show no stack.

## 6. Verification summary

| | |
|---|---|
| Rules checked | 27 |
| Backed by a test | 20 (rows 1-5, 7-11, 13-17, 19-22, 24) |
| Checked by reading only | 4 (rows 6, 23, 26, 27) |
| Decision only | 2 (rows 12, 18) |
| Open bug | 1 (row 25, low) |
| Bugs found in total | 2 (row 22 fixed; row 25 not fixed) |
| Needs product decision | 5 items in section 3 |
| Not exercised | Service wiring of `forcePackNow`, settlement, restart recovery, concurrency (need a database or live sockets) |
