/**
 * Rules-audit tests for the poker engine (POKER_RULES_SPEC.md). Pure: no DB, no network.
 * Decks are seeded/ordered for determinism; production shuffling is untouched.
 * `it.fails` marks a known deviation that needs a product decision: it passes while the
 * deviation exists and starts failing (so someone notices) once it is fixed.
 */
import { describe, expect, it } from "vitest";

import {
  applyAction,
  buildSidePots,
  computeRake,
  createDeck,
  forceFold,
  legalActions,
  publicPlayerView,
  shuffleDeck,
  startHand,
  timeoutAction,
  totalChips,
  type EnginePlayer,
  type TableHandState,
} from "./poker.engine.ts";
import { compareHands, evaluateBestHand, scoreFive } from "./poker.eval.ts";

const BB = 100;
const SB = 50;
const STACK = 10_000;

// ── helpers ──────────────────────────────────────────────────────────────────

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seededDeck(rng: () => number): string[] {
  const d = createDeck();
  for (let i = d.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [d[i], d[j]] = [d[j]!, d[i]!];
  }
  return d;
}

/** pop() deals from the end, so list cards in dealing order and reverse them onto the deck. */
function deckOrder(...cards: string[]): string[] {
  const used = new Set(cards);
  return [...createDeck().filter((c) => !used.has(c)), ...[...cards].reverse()];
}

function start(opts: {
  n?: number;
  dealerSeat?: number;
  stacks?: number[];
  deck?: string[];
  variant?: "holdem" | "omaha";
  smallBlind?: number;
  bigBlind?: number;
  rakePercent?: number;
  rakeCap?: number;
  burn?: boolean;
  allowFoldWhenCheck?: boolean;
}): TableHandState {
  const n = opts.n ?? 3;
  return startHand({
    handId: 1,
    handNo: 1,
    seats: Array.from({ length: n }, (_, i) => ({ userId: i + 1, seatIndex: i + 1, stack: opts.stacks?.[i] ?? STACK })),
    dealerSeat: opts.dealerSeat ?? 1,
    smallBlind: opts.smallBlind ?? SB,
    bigBlind: opts.bigBlind ?? BB,
    rakePercent: opts.rakePercent ?? 0,
    rakeCap: opts.rakeCap ?? 0,
    variant: opts.variant ?? "holdem",
    deck: opts.deck,
    config: { burnCards: opts.burn ?? false, allowFoldWhenCheck: opts.allowFoldWhenCheck ?? false },
  });
}

function act(s: TableHandState, userId: number, action: Parameters<typeof applyAction>[2], amount?: number) {
  const r = applyAction(s, userId, action, amount);
  if (!r.ok) throw new Error(r.error);
  return r;
}

function actorId(s: TableHandState): number {
  const p = s.players.find((x) => x.seatIndex === s.actingSeat);
  if (!p) throw new Error("no actor");
  return p.userId;
}

/** Everyone calls/checks until the flop is dealt. */
function toFlop(s: TableHandState): TableHandState {
  let guard = 0;
  while (s.street === "preflop" && guard++ < 20) {
    const id = actorId(s);
    const legal = legalActions(s, id);
    act(s, id, legal.actions.includes("check") ? "check" : "call");
  }
  return s;
}

const cards = (s: string) => s.split(" ");

// ── independent reference evaluator (spec §7), deliberately written differently ──

const VAL: Record<string, number> = { "2": 2, "3": 3, "4": 4, "5": 5, "6": 6, "7": 7, "8": 8, "9": 9, T: 10, J: 11, Q: 12, K: 13, A: 14 };

function refKey(five: string[]): number[] {
  const v = five.map((c) => VAL[c[0]!]!).sort((a, b) => b - a);
  const flush = new Set(five.map((c) => c[1])).size === 1;
  const cnt = new Map<number, number>();
  for (const x of v) cnt.set(x, (cnt.get(x) ?? 0) + 1);
  const groups = [...cnt.entries()].map(([r, c]) => ({ r, c })).sort((a, b) => b.c - a.c || b.r - a.r);
  const sig = groups.map((g) => g.c).join("");
  const have = new Set(v);
  let straightHigh = 0;
  for (let hi = 14; hi >= 5; hi -= 1) {
    const need = [0, 1, 2, 3, 4].map((k) => (hi - k === 1 ? 14 : hi - k));
    if (need.every((x) => have.has(x))) {
      straightHigh = hi;
      break;
    }
  }
  const straight = straightHigh > 0 && sig === "11111";
  const tb = groups.map((g) => g.r);
  if (straight && flush) return [8, straightHigh];
  if (sig === "41") return [7, ...tb];
  if (sig === "32") return [6, ...tb];
  if (flush) return [5, ...v];
  if (straight) return [4, straightHigh];
  if (sig === "311") return [3, ...tb];
  if (sig === "221") return [2, ...tb];
  if (sig === "2111") return [1, ...tb];
  return [0, ...v];
}

function cmpKey(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

function choose<T>(arr: T[], k: number): T[][] {
  if (k === 0) return [[]];
  if (arr.length < k) return [];
  const [first, ...rest] = arr;
  return [...choose(rest, k - 1).map((c) => [first!, ...c]), ...choose(rest, k)];
}

function refBest(variant: "holdem" | "omaha", hole: string[], board: string[]): number[] {
  const sets: string[][] =
    variant === "holdem"
      ? choose([...hole, ...board], 5)
      : choose(hole, 2).flatMap((h) => choose(board, 3).map((b) => [...h, ...b]));
  return sets.map(refKey).reduce((best, k) => (cmpKey(k, best) > 0 ? k : best));
}

// ── A. deck, shuffle, dealing ────────────────────────────────────────────────

describe("A. deck, shuffle and dealing (§2)", () => {
  it("shuffleDeck returns a permutation and leaves its input alone", () => {
    const d = createDeck();
    const s = shuffleDeck(d);
    expect(s).toHaveLength(52);
    expect(new Set(s).size).toBe(52);
    expect([...s].sort()).toEqual([...d].sort());
    expect(d).toEqual(createDeck());
  });

  it("the top card is uniform over 20,800 shuffles (6.5 sigma tolerance)", () => {
    const hits = new Map<string, number>();
    for (let i = 0; i < 20_800; i += 1) {
      const top = shuffleDeck(createDeck())[51]!;
      hits.set(top, (hits.get(top) ?? 0) + 1);
    }
    expect(hits.size).toBe(52);
    for (const n of hits.values()) expect(Math.abs(n - 400)).toBeLessThan(130);
  }, 60_000);

  it("deals one card at a time clockwise from the small blind (§2.3)", () => {
    const s = start({ n: 3, dealerSeat: 1, deck: deckOrder(...cards("2c 3c 4c 5c 6c 7c")) });
    expect(s.smallBlindSeat).toBe(2);
    const hole = (seat: number) => s.players.find((p) => p.seatIndex === seat)!.holeCards;
    expect(hole(2)).toEqual(["2c", "5c"]);
    expect(hole(3)).toEqual(["3c", "6c"]);
    expect(hole(1)).toEqual(["4c", "7c"]);
  });

  it("Omaha deals four hole cards, alternating seats (§2.3)", () => {
    const s = start({ n: 2, dealerSeat: 1, variant: "omaha", deck: deckOrder(...cards("2c 3c 4c 5c 6c 7c 8c 9c")) });
    expect(s.players.find((p) => p.seatIndex === 1)!.holeCards).toEqual(["2c", "4c", "6c", "8c"]);
    expect(s.players.find((p) => p.seatIndex === 2)!.holeCards).toEqual(["3c", "5c", "7c", "9c"]);
  });

  it("capacity (§2.6): 10-handed Omaha with burns needs 48 cards and 11-handed exactly 52; 12-handed does not fit", () => {
    expect(() => start({ n: 10, variant: "omaha", burn: true })).not.toThrow();
    expect(() => start({ n: 11, variant: "omaha", burn: true })).not.toThrow();
    expect(() => start({ n: 12, variant: "omaha", burn: true })).toThrow(/Too many players/);
  });

  it("no card is dealt twice through an all-in runout with burns", () => {
    const s = start({ n: 2, dealerSeat: 1, burn: true });
    act(s, actorId(s), "all_in");
    const r = act(s, actorId(s), "call");
    expect(r.handOver).toBe(true);
    const seen = [...s.board, ...s.players.flatMap((p) => p.holeCards), ...s.deck];
    // burned cards left the deck, so the rest are unique and nothing is duplicated
    expect(new Set(seen).size).toBe(seen.length);
    expect(s.board).toHaveLength(5);
    expect(seen.length).toBe(52 - 3); // 3 burns
  });
});

// ── B. blinds and positions ──────────────────────────────────────────────────

describe("B. blinds and positions (§3)", () => {
  it("a dead button past the last occupied seat wraps to the first seat (§3.5)", () => {
    const s = startHand({
      handId: 1,
      handNo: 2,
      seats: [1, 2, 3].map((i) => ({ userId: i, seatIndex: i, stack: STACK })),
      dealerSeat: 9, // empty seat after the last player
      smallBlind: SB,
      bigBlind: BB,
      rakePercent: 0,
      rakeCap: 0,
      config: { burnCards: false },
    });
    expect(s.smallBlindSeat).toBe(1);
    expect(s.bigBlindSeat).toBe(2);
    expect(s.actingSeat).toBe(3);
  });

  it("a short small blind posts everything and is all-in (§3.11)", () => {
    const s = start({ n: 3, dealerSeat: 1, stacks: [STACK, 30, STACK] });
    const sb = s.players.find((p) => p.seatIndex === s.smallBlindSeat)!;
    expect(sb.betStreet).toBe(30);
    expect(sb.allIn).toBe(true);
    expect(s.currentBet).toBe(BB);
  });

  it("both blinds all-in and UTG folds: straight to a runout, chips conserved, excess returned (§13)", () => {
    const s = start({ n: 3, dealerSeat: 1, stacks: [STACK, 40, 90] });
    const before = totalChips(s);
    expect(s.players.filter((p) => p.allIn)).toHaveLength(2);
    const r = act(s, actorId(s), "fold");
    expect(r.handOver).toBe(true);
    expect(s.board).toHaveLength(5);
    expect(totalChips(s)).toBe(before);
    // BB contributed 90, SB 40: the 50 nobody could call goes back to the BB
    expect(r.result!.pot).toBe(80);
  });

  // §13 "only two players, both all-in from blinds: straight to runout". startHand returns a
  // state with no actor and no way to deal on, so the hand would sit there. Unreachable today
  // because tables require a stack of at least minBuyIn, but the engine should not allow it.
  it.fails("both players all-in from the blinds does not leave the hand without an actor", () => {
    const s = start({ n: 2, dealerSeat: 1, stacks: [40, 90] });
    expect(s.actingSeat !== null || s.street === "showdown").toBe(true);
  });
});

// ── C. betting ───────────────────────────────────────────────────────────────

describe("C. betting (§5)", () => {
  it("rejects out-of-turn, unknown players and a second action in a row", () => {
    const s = start({ n: 3, dealerSeat: 1 });
    const first = actorId(s);
    const other = s.players.find((p) => p.userId !== first)!.userId;
    expect(applyAction(s, other, "call").ok).toBe(false);
    expect(applyAction(s, 99, "call").ok).toBe(false);
    act(s, first, "call");
    const again = applyAction(s, first, "call");
    expect(again.ok).toBe(false);
  });

  it("rejects actions after the hand is finished", () => {
    const s = start({ n: 2, dealerSeat: 1 });
    act(s, actorId(s), "fold");
    expect(s.street).toBe("showdown");
    const r = applyAction(s, 1, "check");
    expect(r.ok).toBe(false);
  });

  it("check is illegal facing a bet; fold is illegal when check is free unless configured (§5.2)", () => {
    const s = start({ n: 3, dealerSeat: 1 });
    expect(applyAction(s, actorId(s), "check").ok).toBe(false);
    const t = toFlop(start({ n: 3, dealerSeat: 1 }));
    expect(applyAction(t, actorId(t), "fold").ok).toBe(false);
    const u = toFlop(start({ n: 3, dealerSeat: 1, allowFoldWhenCheck: true }));
    expect(legalActions(u, actorId(u)).actions).toContain("fold");
  });

  it("a bet below one big blind is rejected unless it is all-in (§5.3)", () => {
    const s = toFlop(start({ n: 3, dealerSeat: 1 }));
    const id = actorId(s);
    expect(applyAction(s, id, "bet", BB - 1).ok).toBe(false);
    expect(applyAction(s, id, "bet", BB).ok).toBe(true);
  });

  it("an opening all-in below one big blind keeps the full-raise size at the big blind (§5.8)", () => {
    const s = toFlop(start({ n: 3, dealerSeat: 1 }));
    const id = actorId(s);
    s.players.find((p) => p.userId === id)!.stack = 60;
    act(s, id, "all_in");
    expect(s.currentBet).toBe(60);
    expect(s.lastFullRaiseSize).toBe(BB);
    // next player may raise to 60 + 100
    expect(legalActions(s, actorId(s)).minRaiseTo).toBe(160);
  });

  it("an amount above the stack is capped at all-in (§5.14)", () => {
    const s = start({ n: 2, dealerSeat: 1, stacks: [1000, 1000] });
    const id = actorId(s);
    const r = act(s, id, "raise", 999_999);
    const p = r.state.players.find((x) => x.userId === id)!;
    expect(p.allIn).toBe(true);
    expect(p.totalBet).toBe(1000);
  });

  it("rejects non-finite and non-numeric amounts without touching the state (§5.14)", () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, "100" as unknown as number, null as unknown as number]) {
      const s = start({ n: 3, dealerSeat: 1 });
      const snapshot = JSON.stringify(s.players) + s.pot + s.currentBet;
      const r = applyAction(s, actorId(s), "raise", bad);
      expect(r.ok).toBe(false);
      expect(JSON.stringify(s.players) + s.pot + s.currentBet).toBe(snapshot);
    }
  });

  it("a call for at least the whole stack is turned into an all-in call (§5.14)", () => {
    const t = start({ n: 3, dealerSeat: 1, stacks: [60, STACK, STACK] });
    // seat 1 is UTG with 60 and faces the 100 big blind: stack <= to call
    expect(legalActions(t, actorId(t)).actions).toEqual(expect.arrayContaining(["fold", "all_in"]));
    expect(legalActions(t, actorId(t)).actions).not.toContain("call");
    const r = act(t, actorId(t), "call");
    const p = r.state.players.find((x) => x.userId === 1)!;
    expect(p.allIn).toBe(true);
    expect(p.totalBet).toBe(60);
  });

  it("stack exactly equal to the call: fold or all-in only, no raise (§13)", () => {
    const t = start({ n: 3, dealerSeat: 1, stacks: [BB, STACK, STACK] });
    const legal = legalActions(t, actorId(t));
    expect(legal.actions.sort()).toEqual(["all_in", "fold"]);
  });

  it("stack between the call and a full raise: all-in is an incomplete raise that does not move the raise size (§5.7)", () => {
    const t = start({ n: 3, dealerSeat: 1, stacks: [150, STACK, STACK] });
    const id = actorId(t);
    expect(legalActions(t, id).actions).toEqual(expect.arrayContaining(["fold", "call", "all_in"]));
    expect(applyAction(t, id, "raise", 120).ok).toBe(false); // below the 200 minimum and not all-in
    const u = start({ n: 3, dealerSeat: 1, stacks: [150, STACK, STACK] });
    act(u, actorId(u), "all_in");
    expect(u.currentBet).toBe(150);
    expect(u.lastFullRaiseSize).toBe(BB);
  });

  it("everyone folds to the big blind: BB wins the small blind, no flop, no rake (§4.1, §13)", () => {
    const s = start({ n: 3, dealerSeat: 1, rakePercent: 10, rakeCap: 100 });
    const before = totalChips(s);
    act(s, actorId(s), "fold"); // UTG (button in 3-handed)
    const r = act(s, actorId(s), "fold"); // SB
    expect(r.handOver).toBe(true);
    expect(s.board).toHaveLength(0);
    expect(r.result!.rake).toBe(0);
    // the BB gets 50 of their own blind back as an uncalled bet (§5.12), so the pot is 2 x SB
    expect(r.result!.winners).toEqual([{ userId: 3, amount: 2 * SB }]);
    expect(s.players.find((p) => p.userId === 3)!.stack).toBe(STACK + SB);
    expect(totalChips(s)).toBe(before);
  });

  it("everyone checks every street to showdown with an unchanged pot (§13)", () => {
    const s = toFlop(start({ n: 3, dealerSeat: 1 }));
    const pot = s.pot;
    let r = null as ReturnType<typeof act> | null;
    for (let i = 0; i < 9 && s.street !== "showdown"; i += 1) r = act(s, actorId(s), "check");
    expect(s.street).toBe("showdown");
    expect(r!.handOver).toBe(true);
    expect(r!.result!.pot).toBe(pot);
    expect(s.board).toHaveLength(5);
  });

  it("a bet called all-in for less, others fold: the excess goes back to the bettor (§5.12)", () => {
    const s = toFlop(start({ n: 3, dealerSeat: 1 }));
    const bettor = actorId(s);
    act(s, bettor, "bet", 2000);
    const short = actorId(s);
    s.players.find((p) => p.userId === short)!.stack = 500;
    const before = totalChips(s);
    act(s, short, "all_in"); // calls 500 all-in for less than 2000
    act(s, actorId(s), "fold");
    expect(s.street).toBe("showdown");
    // contributions: bettor 100 + 2000, short 100 + 500; the 1500 nobody matched is returned
    expect(s.players.find((p) => p.userId === bettor)!.totalBet).toBe(600);
    expect(totalChips(s)).toBe(before);
  });

  it("timeoutAction checks when free, otherwise folds (§11.1)", () => {
    const s = start({ n: 3, dealerSeat: 1 });
    expect(timeoutAction(s, actorId(s)).action).toBe("fold");
    const t = toFlop(start({ n: 3, dealerSeat: 1 }));
    expect(timeoutAction(t, actorId(t)).action).toBe("check");
  });
});

// ── D. mid-hand leave (forceFold) ────────────────────────────────────────────

describe("D. leaving mid-hand (§10.7)", () => {
  it("folding a player who is not to act leaves the current actor's turn alone", () => {
    const s = start({ n: 4, dealerSeat: 1 });
    const actor = s.actingSeat;
    const sbId = s.players.find((p) => p.seatIndex === s.smallBlindSeat)!.userId;
    expect(sbId).not.toBe(actorId(s));
    const r = forceFold(s, sbId);
    expect(r.ok).toBe(true);
    expect(r.ok && r.handOver).toBe(false);
    expect(s.actingSeat).toBe(actor);
  });

  it("folding the player who is to act moves the action on", () => {
    const s = start({ n: 4, dealerSeat: 1 });
    const first = s.actingSeat;
    forceFold(s, actorId(s));
    expect(s.actingSeat).not.toBe(first);
    expect(s.actingSeat).not.toBeNull();
  });
});

// ── E. pots ──────────────────────────────────────────────────────────────────

function player(userId: number, totalBet: number, folded = false): EnginePlayer {
  return { userId, seatIndex: userId, stack: 0, holeCards: [], betStreet: 0, totalBet, folded, allIn: false, sittingOut: false, betLevelWhenLastActed: null, actedThisStreet: true };
}

describe("E. side pots (§6)", () => {
  it("merges consecutive pots with identical eligibility", () => {
    const pots = buildSidePots([player(1, 100), player(2, 100), player(3, 300)]);
    expect(pots).toEqual([
      { amount: 300, eligibleUserIds: [1, 2, 3] },
      { amount: 200, eligibleUserIds: [3] },
    ]);
  });

  it("random contributions: pots sum to contributions, folded players are never eligible, eligibility only shrinks (§12)", { timeout: 60_000 }, () => {
    const rng = mulberry32(7);
    for (let i = 0; i < 3000; i += 1) {
      const n = 2 + Math.floor(rng() * 8);
      const ps = Array.from({ length: n }, (_, k) => player(k + 1, Math.floor(rng() * 40) * 25 + 25, rng() < 0.3));
      if (ps.every((p) => p.folded)) ps[0]!.folded = false;
      // a folded player can never have put in more than every active player (the highest bet is never folded away)
      const maxActive = Math.max(...ps.filter((p) => !p.folded).map((p) => p.totalBet));
      for (const p of ps) if (p.folded && p.totalBet > maxActive) p.totalBet = maxActive;
      const pots = buildSidePots(ps);
      const total = ps.reduce((s, p) => s + p.totalBet, 0);
      expect(Math.round(pots.reduce((s, p) => s + p.amount, 0) * 100)).toBe(Math.round(total * 100));
      const folded = new Set(ps.filter((p) => p.folded).map((p) => p.userId));
      for (const pot of pots) for (const id of pot.eligibleUserIds) expect(folded.has(id)).toBe(false);
      for (let k = 1; k < pots.length; k += 1) {
        const prev = new Set(pots[k - 1]!.eligibleUserIds);
        for (const id of pots[k]!.eligibleUserIds) expect(prev.has(id)).toBe(true);
      }
    }
  });

  it("three all-ins that all tie on a board-playing hand: every pot splits among its eligible players", () => {
    const board = cards("As Ks Qs Js Ts");
    const hole = cards("2c 3c 2d 3d 2h 3h"); // none of these improves a royal flush on the board
    const s = start({ n: 3, dealerSeat: 1, stacks: [1000, 3000, 5000], deck: deckOrder(...hole, ...board) });
    act(s, actorId(s), "all_in");
    act(s, actorId(s), "all_in");
    const r = act(s, actorId(s), "all_in");
    expect(r.handOver).toBe(true);
    const stack = (id: number) => s.players.find((p) => p.userId === id)!.stack;
    expect([stack(1), stack(2), stack(3)]).toEqual([1000, 3000, 5000]);
  });
});

// ── F. rake ──────────────────────────────────────────────────────────────────

describe("F. rake (§10.10)", () => {
  it("is capped, skipped without a flop, and skipped for uncontested hands", () => {
    expect(computeRake(1000, 5, 20, true)).toBe(20);
    expect(computeRake(1000, 5, 0, true)).toBe(50);
    expect(computeRake(1000, 5, 20, true, false)).toBe(0);
    expect(computeRake(1000, 5, 20, false)).toBe(0);
  });

  it("showdown with rake conserves chips: stacks + rake equal the starting total", () => {
    const s = toFlop(start({ n: 3, dealerSeat: 1, rakePercent: 5, rakeCap: 3 }));
    const before = totalChips(s);
    let r: ReturnType<typeof act> | null = null;
    for (let i = 0; i < 9 && s.street !== "showdown"; i += 1) r = act(s, actorId(s), "check");
    const rake = r!.result!.rake;
    expect(rake).toBeGreaterThan(0);
    expect(rake).toBeLessThanOrEqual(3);
    expect(Math.round((totalChips(s) + rake) * 100)).toBe(Math.round(before * 100));
  });

  // Needs product decision: a hand that reaches the flop and then ends because everyone folds is
  // never raked (awardUncontested passes contested=false), while §10.10/T9 imply it should be.
  it("[decision] a post-flop fold-out is not raked today", () => {
    const s = toFlop(start({ n: 3, dealerSeat: 1, rakePercent: 5, rakeCap: 100 }));
    act(s, actorId(s), "bet", 500);
    act(s, actorId(s), "fold");
    const r = act(s, actorId(s), "fold");
    expect(r.handOver).toBe(true);
    expect(r.result!.rake).toBe(0);
  });

  // §10.10: "rounded down to the smallest unit". computeRake rounds to nearest: 5% of 1.10 is 5.5 cents.
  it.fails("rounds the rake down to the cent", () => {
    expect(computeRake(1.1, 5, 0, true)).toBe(0.05);
  });
});

// ── G. hand ranking ──────────────────────────────────────────────────────────

describe("G. hand ranking (§7)", () => {
  const better = (a: string, b: string) => compareHands(scoreFive(cards(a)), scoreFive(cards(b))) > 0;

  it("steel wheel ranks below a 6-high straight flush; royal beats both", () => {
    expect(better("6h 5h 4h 3h 2h", "Ah 2h 3h 4h 5h")).toBe(true);
    expect(better("Ah Kh Qh Jh Th", "6h 5h 4h 3h 2h")).toBe(true);
  });

  it("flush vs flush is decided by the highest differing card across all five", () => {
    expect(better("Ah 9h 7h 5h 3h", "Ah 9h 7h 5h 2h")).toBe(true);
  });

  it("full house: trips rank first, then the pair", () => {
    expect(better("Ks Kd Kc 2s 2d", "Qs Qd Qc As Ad")).toBe(true);
    expect(better("Ks Kd Kc 3s 3d", "Ks Kd Kc 2s 2d")).toBe(true);
  });

  it("two pair: top pair, second pair, then the kicker", () => {
    expect(better("As Ad 3c 3s 9h", "As Ad 2c 2s Kh")).toBe(true);
    expect(better("As Ad 3c 3s 9h", "As Ad 3c 3s 8h")).toBe(true);
  });

  it("identical five cards in different suits tie (§7.2)", () => {
    expect(compareHands(scoreFive(cards("As Kd Qc Jh 9s")), scoreFive(cards("Ad Kh Qs Jc 9d")))).toBe(0);
  });

  it("7 cards with three pairs: the kicker may come from the third pair (§13)", () => {
    const h = evaluateBestHand(cards("Ks Kd"), cards("Qs Qd 5c 5h 4s"));
    expect(h.name).toBe("Two Pair");
    expect(h.tiebreak).toEqual([13, 12, 5]);
  });

  it("7 cards with two sets of trips make a full house, higher trips full of lower (§13)", () => {
    const h = evaluateBestHand(cards("Ks Kd"), cards("Kc 9s 9d 9h 2c"));
    expect(h.name).toBe("Full House");
    expect(h.tiebreak).toEqual([13, 9]);
  });

  it("7 cards of one suit play the best five of that suit (§13)", () => {
    const h = evaluateBestHand(cards("Ah 9h"), cards("7h 5h 3h 2h Kd"));
    expect(h.name).toBe("Flush");
    expect(h.tiebreak).toEqual([14, 9, 7, 5, 3]);
  });

  it("Omaha: a flush needs exactly two suited hole cards, even with four in hand (§7.6)", () => {
    const hole = cards("Ah Kh Qh Jh");
    const noFlush = evaluateBestHand(hole, cards("2h 5h 9c Td 3s"), "omaha");
    expect(noFlush.name).not.toBe("Flush"); // only two board hearts
    const flush = evaluateBestHand(hole, cards("2h 5h 9h Td 3s"), "omaha");
    expect(flush.name).toBe("Flush");
  });

  it("matches an independent brute-force evaluator on 4,000 Hold'em and 1,500 Omaha showdowns (T23)", () => {
    const rng = mulberry32(2024);
    for (let i = 0; i < 4000; i += 1) {
      const d = seededDeck(rng);
      const board = d.splice(0, 5);
      const a = d.splice(0, 2);
      const b = d.splice(0, 2);
      const ea = evaluateBestHand(a, board, "holdem");
      const eb = evaluateBestHand(b, board, "holdem");
      const ra = refBest("holdem", a, board);
      const rb = refBest("holdem", b, board);
      expect(ea.rank).toBe(ra[0]);
      expect(Math.sign(compareHands(ea, eb))).toBe(Math.sign(cmpKey(ra, rb)));
    }
    for (let i = 0; i < 1500; i += 1) {
      const d = seededDeck(rng);
      const board = d.splice(0, 5);
      const a = d.splice(0, 4);
      const b = d.splice(0, 4);
      const ea = evaluateBestHand(a, board, "omaha");
      const eb = evaluateBestHand(b, board, "omaha");
      const ra = refBest("omaha", a, board);
      const rb = refBest("omaha", b, board);
      expect(ea.rank).toBe(ra[0]);
      expect(Math.sign(compareHands(ea, eb))).toBe(Math.sign(cmpKey(ra, rb)));
    }
  }, 120_000);
});

// ── H. what each viewer may see ──────────────────────────────────────────────

describe("H. private cards (§2.5, §4.1, §8.3)", () => {
  it("shows only the viewer's own cards during play and never another player's stack", () => {
    const s = start({ n: 3, dealerSeat: 1 });
    const [me, them] = s.players;
    expect(publicPlayerView(me!, me!.userId, false).holeCards).toEqual(me!.holeCards);
    expect(publicPlayerView(them!, me!.userId, false).holeCards).toBeNull();
    expect(publicPlayerView(them!, me!.userId, false).stack).toBe(0);
  });

  it("at a contested showdown folded hands stay hidden; live hands are shown", () => {
    const s = start({ n: 3, dealerSeat: 1 });
    const [a, b, c] = s.players;
    b!.folded = true;
    expect(publicPlayerView(a!, c!.userId, true).holeCards).toEqual(a!.holeCards);
    expect(publicPlayerView(b!, c!.userId, true).holeCards).toBeNull();
    // a folded player can still see their own cards
    expect(publicPlayerView(b!, b!.userId, true).holeCards).toEqual(b!.holeCards);
  });
});

// ── I. property fuzz of the whole hand loop (T22) ────────────────────────────

describe("I. fuzz: random legal play never breaks the §12 invariants", () => {
  function runFuzz(variant: "holdem" | "omaha", hands: number, seed: number) {
    const rng = mulberry32(seed);
    for (let h = 0; h < hands; h += 1) {
      const n = 2 + Math.floor(rng() * 8); // 2..9
      const stacks = Array.from({ length: n }, () => (rng() < 0.3 ? 20 + Math.floor(rng() * 300) : 300 + Math.floor(rng() * 3000)));
      stacks[0] = Math.max(stacks[0]!, 300); // at least one player can act after the blinds (see the it.fails above)
      const s = start({ n, stacks, dealerSeat: 1 + Math.floor(rng() * n), variant, deck: seededDeck(rng), burn: rng() < 0.5 });
      const startTotal = totalChips(s);
      let over = false;
      let result: ReturnType<typeof act>["result"];
      for (let step = 0; step < 400 && !over; step += 1) {
        const id = actorId(s);
        const legal = legalActions(s, id);
        expect(legal.actions.length).toBeGreaterThan(0);
        const roll = rng();
        let action = legal.actions[0]!;
        const passive = legal.actions.includes("check") ? "check" : legal.actions.includes("call") ? "call" : null;
        const aggressive = legal.actions.includes("raise") ? "raise" : legal.actions.includes("bet") ? "bet" : null;
        if (roll < 0.15 && legal.actions.includes("fold") && legal.callAmount > 0) action = "fold";
        else if (roll < 0.65 && passive) action = passive;
        else if (roll < 0.9 && aggressive) action = aggressive;
        else if (legal.actions.includes("all_in")) action = "all_in";
        else action = passive ?? (legal.actions.includes("fold") ? "fold" : legal.actions[0]!);

        let amount: number | undefined;
        if (action === "raise" || action === "bet") {
          const lo = Math.min(action === "raise" ? legal.minRaiseTo : legal.minBet, legal.maxBet);
          amount = Math.round(lo + rng() * (legal.maxBet - lo));
        }
        const r = applyAction(s, id, action, amount);
        if (!r.ok) throw new Error(`hand ${h} step ${step}: legal action ${action} ${amount} rejected: ${r.error}`);

        for (const p of s.players) {
          expect(Number.isFinite(p.stack)).toBe(true);
          expect(p.stack).toBeGreaterThanOrEqual(0);
        }
        expect(Number.isFinite(s.pot)).toBe(true);
        expect(s.pot).toBeGreaterThanOrEqual(0);
        expect(Math.abs(totalChips(s) - startTotal)).toBeLessThan(0.005);
        if (r.handOver) {
          over = true;
          result = r.result;
        } else {
          const to = s.players.find((p) => p.seatIndex === s.actingSeat);
          expect(to && !to.folded && !to.allIn && to.stack > 0).toBe(true);
        }
      }
      expect(over).toBe(true);
      const res = result!;
      const winTotal = res.winners.reduce((t, w) => t + Math.round(w.amount * 100), 0);
      expect(winTotal + Math.round(res.rake * 100)).toBe(Math.round(res.pot * 100));
      expect(Math.round(res.sidePots.reduce((t, p) => t + p.amount, 0) * 100)).toBe(Math.round(res.pot * 100));
      const folded = new Set(s.players.filter((p) => p.folded).map((p) => p.userId));
      for (const pot of res.sidePots) for (const id of pot.eligibleUserIds) expect(folded.has(id)).toBe(false);
      // §12.6: nobody wins more than they could take from each opponent
      for (const w of res.winners) {
        const mine = s.players.find((p) => p.userId === w.userId)!.totalBet;
        const cap = s.players.reduce((t, p) => t + Math.min(p.totalBet, mine), 0);
        expect(w.amount).toBeLessThanOrEqual(cap + 0.005);
      }
      expect(Math.abs(s.players.reduce((t, p) => t + p.stack, 0) - startTotal)).toBeLessThan(0.005);
    }
  }

  it("Hold'em, 2,000 hands, 2-9 players, short and deep stacks", () => runFuzz("holdem", 2000, 11), 120_000);
  it("Omaha, 1,000 hands, 2-9 players, short and deep stacks", () => runFuzz("omaha", 1000, 12), 120_000);
});
