import { describe, expect, it } from "vitest";

import {
  applyAction,
  compareHands,
  createDeck,
  forcePack,
  legalActions,
  potLimitFor,
  publicPlayerView,
  scoreHand,
  shuffleDeck,
  startHand,
  timeoutAction,
  type TeenPattiActionType,
  type TeenPattiHandState,
} from "./teen-patti.engine.ts";

/**
 * Rules audit tests (see docs/game-redesign/teen-patti-rules-audit.md).
 * Everything here is deterministic: cards are overwritten after the deal.
 */

function game(opts: {
  boot?: number;
  stacks: number[];
  cards?: string[][];
  seats?: number[];
  dealerSeat?: number;
}): TeenPattiHandState {
  const boot = opts.boot ?? 10;
  const seats = opts.seats ?? opts.stacks.map((_, i) => i);
  const s = startHand({
    handId: 1,
    handNo: 1,
    boot,
    seats: opts.stacks.map((stack, i) => ({ userId: i + 1, seatIndex: seats[i]!, stack })),
    dealerSeat: opts.dealerSeat ?? seats[seats.length - 1]!,
  });
  if (opts.cards) s.players.forEach((p, i) => (p.cards = opts.cards![i]!));
  return s;
}

function act(s: TeenPattiHandState, userId: number, action: TeenPattiActionType) {
  const r = applyAction(s, userId, action);
  if (!r.ok) throw new Error(`${action} by ${userId}: ${r.error}`);
  return r;
}

const cents = (n: number) => Math.round(n * 100);

describe("deck and shuffle", () => {
  it("has 52 distinct cards: 13 ranks x 4 suits", () => {
    const deck = createDeck();
    expect(deck).toHaveLength(52);
    expect(new Set(deck).size).toBe(52);
    expect(deck.filter((c) => c.endsWith("s"))).toHaveLength(13);
  });

  it("shuffle returns a permutation and does not touch its input", () => {
    const deck = createDeck();
    const copy = [...deck];
    const out = shuffleDeck(deck);
    expect(deck).toEqual(copy);
    expect([...out].sort()).toEqual([...deck].sort());
  });

  it("puts every card on top about equally often (no obvious bias)", () => {
    const N = 10_400; // expected 200 per card, sd ~14: +-6 sd is 116..284
    const top = new Map<string, number>();
    for (let i = 0; i < N; i += 1) {
      const c = shuffleDeck(createDeck())[51]!;
      top.set(c, (top.get(c) ?? 0) + 1);
    }
    expect(top.size).toBe(52);
    for (const n of top.values()) {
      expect(n).toBeGreaterThan(110);
      expect(n).toBeLessThan(290);
    }
  });

  it("deals nine distinct cards to three players", () => {
    const s = startHand({
      handId: 1,
      handNo: 1,
      boot: 1,
      seats: [0, 1, 2].map((i) => ({ userId: i + 1, seatIndex: i, stack: 100 })),
      dealerSeat: 0,
    });
    const all = s.players.flatMap((p) => p.cards);
    expect(all).toHaveLength(9);
    expect(new Set(all).size).toBe(9);
  });
});

describe("starting a hand", () => {
  it("collects exactly one boot from every player and records it", () => {
    const s = game({ boot: 5, stacks: [100, 100, 100] });
    expect(s.pot).toBe(15);
    expect(s.players.every((p) => p.stack === 95 && p.totalBet === 5)).toBe(true);
    expect(s.actionHistory).toHaveLength(3);
    expect(s.currentStake).toBe(5);
  });

  it("leaves out a player who cannot cover the boot, and needs two players", () => {
    const s = game({ boot: 10, stacks: [100, 9.99, 100] });
    expect(s.players.map((p) => p.userId)).toEqual([1, 3]);
    expect(() => game({ boot: 10, stacks: [100, 5] })).toThrow(/at least 2/);
  });

  it("the first to act is the next player after the dealer, wrapping the table", () => {
    expect(game({ stacks: [100, 100, 100], dealerSeat: 0 }).actingSeat).toBe(1);
    expect(game({ stacks: [100, 100, 100], dealerSeat: 2 }).actingSeat).toBe(0);
  });

  it("starts at the lowest seat when the dealer is not at the table", () => {
    expect(game({ stacks: [100, 100], seats: [2, 5], dealerSeat: 4 }).actingSeat).toBe(2);
  });
});

describe("who may act", () => {
  it("rejects actions out of turn, from outsiders, from packed players, and unknown actions", () => {
    const s = game({ stacks: [100, 100, 100] });
    expect(applyAction(s, 2, "chaal")).toEqual({ ok: false, error: "Not your turn" });
    expect(applyAction(s, 99, "pack")).toEqual({ ok: false, error: "Player not in hand" });
    expect(applyAction(s, 1, "sideshow" as TeenPattiActionType)).toEqual({
      ok: false,
      error: "Illegal action: sideshow",
    });
    act(s, 1, "pack");
    expect(applyAction(s, 1, "blind")).toEqual({ ok: false, error: "Not your turn" });
    expect(legalActions(s, 1).actions).toEqual([]);
  });

  it("does not let you look at your cards out of turn (documented limit)", () => {
    const s = game({ stacks: [100, 100, 100] });
    expect(applyAction(s, 2, "see")).toEqual({ ok: false, error: "Not your turn" });
  });

  it("a blind player cannot chaal and a seen player cannot play blind", () => {
    const s = game({ stacks: [100, 100, 100] });
    expect(applyAction(s, 1, "chaal").ok).toBe(false);
    act(s, 1, "see");
    expect(applyAction(s, 1, "blind").ok).toBe(false);
    expect(legalActions(s, 1).actions).toContain("chaal");
  });

  it("does not support sideshow: it is never offered", () => {
    const s = game({ stacks: [100, 100] });
    act(s, 1, "see");
    expect(legalActions(s, 1).actions).not.toContain("sideshow");
  });

  it("raise is also withheld from a blind player who must see first", () => {
    const s = game({ boot: 1, stacks: [1000, 1000] });
    for (let i = 0; i < 4; i += 1) {
      act(s, 1, "blind");
      act(s, 2, "blind");
    }
    const legal = legalActions(s, 1).actions;
    expect(legal).not.toContain("blind");
    expect(legal).not.toContain("raise");
    expect(legal).toContain("see");
  });
});

describe("show", () => {
  it("costs a blind player 1x the stake and a seen player 2x", () => {
    const a = game({ boot: 10, stacks: [500, 500] });
    expect(legalActions(a, 1).showCost).toBe(10);
    act(a, 1, "see");
    expect(legalActions(a, 1).showCost).toBe(20);
  });

  it("is only offered to the player whose turn it is", () => {
    const s = game({ stacks: [100, 100] });
    expect(legalActions(s, 2).actions).toEqual([]);
    expect(applyAction(s, 2, "show")).toEqual({ ok: false, error: "Not your turn" });
  });

  it("is not available with three players", () => {
    const s = game({ stacks: [100, 100, 100] });
    expect(legalActions(s, 1).actions).not.toContain("show");
  });

  it("reveals only the two hands that are left, never a packed hand", () => {
    const s = game({
      stacks: [100, 100, 100],
      cards: [["Ah", "Kd", "9c"], ["2h", "3d", "9s"], ["Qh", "Jd", "8c"]],
    });
    act(s, 1, "pack");
    const r = act(s, 2, "show");
    expect(r.handOver).toBe(true);
    expect(r.result!.reveals.map((x) => x.userId).sort()).toEqual([2, 3]);
    expect(r.result!.winners.map((w) => w.userId)).toEqual([3]);
  });

  it("a three-way tie at the pot limit splits to the cent, remainder to the last winner", () => {
    const s = game({
      boot: 1,
      stacks: [5000, 5000, 5000],
      cards: [["Ah", "Kd", "9c"], ["As", "Kh", "9d"], ["Ac", "Ks", "9h"]],
    });
    s.pot = potLimitFor(1) - 0.01; // 1023.99 plus the next bet crosses the limit
    const before = s.players.reduce((n, p) => n + p.stack, 0) + s.pot;
    const r = act(s, 1, "blind");
    expect(r.handOver).toBe(true);
    expect(r.result!.winners).toHaveLength(3);
    const paid = r.result!.winners.reduce((n, w) => n + cents(w.amount), 0);
    expect(paid).toBe(cents(r.result!.pot));
    const after = s.players.reduce((n, p) => n + p.stack, 0);
    expect(cents(after)).toBe(cents(before)); // nothing created or lost
  });
});

describe("pot limit and uncontested wins", () => {
  it("ends the hand as a showdown of everyone left once the pot reaches the limit", () => {
    const s = game({
      boot: 1,
      stacks: [5000, 5000, 5000],
      cards: [["2h", "3d", "9c"], ["Ah", "Ad", "9s"], ["Kh", "Qd", "8c"]],
    });
    s.pot = potLimitFor(1) - 1;
    const r = act(s, 1, "blind");
    expect(r.handOver).toBe(true);
    expect(r.result!.reveals).toHaveLength(3);
    expect(r.result!.winners[0]!.userId).toBe(2); // pair of aces
  });

  it("an uncontested win reveals nothing and gives the whole pot to the last player", () => {
    const s = game({ boot: 10, stacks: [100, 100, 100] });
    act(s, 1, "pack");
    const r = act(s, 2, "pack");
    expect(r.handOver).toBe(true);
    expect(r.result!.reveals).toEqual([]);
    expect(r.result!.winners).toEqual([{ userId: 3, amount: 30 }]);
    expect(s.players.find((p) => p.userId === 3)!.stack).toBe(120);
  });
});

describe("privacy of cards", () => {
  it("shows others nothing, and you only your own cards once you have looked", () => {
    const s = game({ stacks: [100, 100] });
    const me = s.players[0]!;
    const them = s.players[1]!;
    expect(publicPlayerView(me, me.userId, false).cards).toBeNull();
    act(s, 1, "see");
    expect(publicPlayerView(me, me.userId, false).cards).toEqual(me.cards);
    expect(publicPlayerView(me, them.userId, false).cards).toBeNull();
    expect(publicPlayerView(them, me.userId, false).cards).toBeNull();
  });

  it("never reveals another player's stack", () => {
    const s = game({ stacks: [100, 250] });
    expect(publicPlayerView(s.players[1]!, 1, false).stack).toBe(0);
    expect(publicPlayerView(s.players[1]!, 2, false).stack).toBe(240);
  });

  it("the end-of-hand reveal covers only players who did not pack", () => {
    const s = game({ stacks: [100, 100, 100] });
    act(s, 1, "pack");
    const r = act(s, 2, "show");
    expect(r.ok && r.result!.reveals.every((x) => x.userId !== 1)).toBe(true);
  });
});

describe("timeouts and leaving", () => {
  it("a timeout in a heads-up hand gives the pot to the other player", () => {
    const s = game({ boot: 10, stacks: [100, 100] });
    const action = timeoutAction(s, 1);
    expect(action).toBe("pack");
    const r = act(s, 1, action);
    expect(r.handOver).toBe(true);
    expect(r.result!.winners).toEqual([{ userId: 2, amount: 20 }]);
  });

  it("forcePack: the player on turn leaves, the turn moves on", () => {
    const s = game({ stacks: [100, 100, 100] });
    const r = forcePack(s, 1);
    expect(r).toMatchObject({ ok: true, handOver: false });
    expect(s.actingSeat).toBe(1);
    expect(s.players[0]!.packed).toBe(true);
  });

  it("forcePack: someone not on turn leaves a 3-player hand, the turn stays put", () => {
    const s = game({ stacks: [100, 100, 100] });
    const r = forcePack(s, 3);
    expect(r).toMatchObject({ ok: true, handOver: false });
    expect(s.actingSeat).toBe(0);
    expect(legalActions(s, 1).actions).toContain("show"); // two left now
  });

  it("forcePack: leaving a heads-up hand out of turn ends it and pays the other player", () => {
    // Regression: the service used to set packed = true directly, which left one
    // player in a hand that could never finish (their own pack then left zero active).
    const s = game({ boot: 10, stacks: [100, 100] });
    const r = forcePack(s, 2); // player 1 is on turn
    expect(r).toMatchObject({ ok: true, handOver: true });
    if (r.ok) expect(r.result!.winners).toEqual([{ userId: 1, amount: 20 }]);
    expect(s.players.find((p) => p.userId === 1)!.stack).toBe(110);
  });

  it("forcePack: unknown player is rejected and a repeat is harmless", () => {
    const s = game({ stacks: [100, 100, 100] });
    expect(forcePack(s, 99)).toEqual({ ok: false, error: "Player not in hand" });
    forcePack(s, 3);
    expect(forcePack(s, 3)).toMatchObject({ ok: true, handOver: false });
    expect(s.actionHistory.filter((a) => a.userId === 3 && a.action === "pack")).toHaveLength(1);
  });
});

describe("money across a whole hand", () => {
  it("every cent in is a cent out through blind, chaal, raise and show", () => {
    const s = game({
      boot: 10,
      stacks: [500, 500],
      cards: [["Ah", "Kd", "9c"], ["2h", "2d", "9s"]],
    });
    const start = s.pot + s.players.reduce((n, p) => n + p.stack, 0);
    act(s, 1, "blind");
    act(s, 2, "see");
    act(s, 2, "raise");
    act(s, 1, "see");
    act(s, 1, "chaal");
    const r = act(s, 2, "show");
    expect(r.handOver).toBe(true);
    expect(r.result!.winners[0]!.userId).toBe(2); // pair beats high card
    const end = s.players.reduce((n, p) => n + p.stack, 0);
    expect(cents(end)).toBe(cents(start));
  });

  it("compares equal rank by tiebreak: pair of 3s beats pair of 2s, kicker decides equal pairs", () => {
    expect(compareHands(scoreHand(["3h", "3d", "2c"]), scoreHand(["2h", "2d", "Ac"]))).toBeGreaterThan(0);
    expect(compareHands(scoreHand(["9h", "9d", "Kc"]), scoreHand(["9s", "9c", "Qd"]))).toBeGreaterThan(0);
  });
});
