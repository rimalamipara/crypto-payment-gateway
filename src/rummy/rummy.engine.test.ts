import { describe, expect, it } from "vitest";

import {
  RUMMY_EARLY_DROP_POINTS,
  RUMMY_MAX_POINTS,
  RUMMY_MIDDLE_DROP_POINTS,
} from "./rummy.constants.ts";
import {
  applyAction,
  applyTimeoutSkip,
  cappedScore,
  cardPoint,
  classifyMeld,
  createDeck,
  dropPenaltyFor,
  isPureSequence,
  isSet,
  publicPlayerView,
  scoreHand,
  shuffleDeck,
  startHand,
  validateDeclaration,
  type RummyHandState,
  type RummyPlayer,
} from "./rummy.engine.ts";

// ─── Fixtures (deterministic: no shuffle, no DB) ────────────────────────────────

type P = Partial<RummyPlayer> & { userId: number; seatIndex: number };

const player = (p: P): RummyPlayer => ({
  stack: 500,
  hand: [],
  drew: false,
  hasDrawn: false,
  dropped: false,
  dropPenalty: 0,
  declaredValid: false,
  finalPoints: null,
  ...p,
});

/** closedDeck is popped from the end, so the LAST element is the next card drawn. */
const table = (players: P[], over: Partial<RummyHandState> = {}): RummyHandState => ({
  handId: 1,
  handNo: 1,
  phase: "playing",
  closedDeck: ["9s", "8s", "7s", "6s", "5s", "4s", "3s"],
  discardPile: ["Jc"],
  players: players.map(player),
  actingSeat: Math.min(...players.map((p) => p.seatIndex)),
  turnOrder: players.map((p) => p.seatIndex).sort((a, b) => a - b),
  winnerId: null,
  pointValue: 1,
  startedAt: "2026-01-01T00:00:00.000Z",
  ...over,
});

/** 3 + 3 + 3 + 4 = 13 cards: two pure sequences and a set of kings. */
const MELDED = ["Ah", "2h", "3h", "4c", "5c", "6c", "7d", "8d", "9d", "Ks", "Kd", "Kc", "Kh"];
const MELDS = [MELDED.slice(0, 3), MELDED.slice(3, 6), MELDED.slice(6, 9), MELDED.slice(9)];
/** 13 low cards worth 62 points: under the 80 cap, so the exact amount shows. */
const LOW13 = ["2s", "2d", "3s", "3d", "4s", "4d", "5s", "5d", "6s", "6d", "7s", "7d", "8s"];

const sum = (s: RummyHandState) => s.players.reduce((t, p) => t + p.stack, 0);

// ─── Deck ───────────────────────────────────────────────────────────────────────

describe("deck", () => {
  it("is one 52-card deck, 13 ranks x 4 suits, with no jokers", () => {
    const deck = createDeck();
    expect(deck).toHaveLength(52);
    expect(new Set(deck).size).toBe(52);
    expect(deck.every((c) => /^[A23456789TJQK][hdcs]$/.test(c))).toBe(true);
  });

  it("shuffle keeps the same cards and does not change its input", () => {
    const deck = createDeck();
    const copy = [...deck];
    const shuffled = shuffleDeck(deck);
    expect(deck).toEqual(copy);
    expect([...shuffled].sort()).toEqual([...deck].sort());
  });

  it("deals 13 cards each, one open card, rest closed (2 players)", () => {
    const s = startHand({
      handId: 1,
      handNo: 1,
      pointValue: 1,
      seats: [
        { userId: 1, seatIndex: 0, stack: 100 },
        { userId: 2, seatIndex: 1, stack: 100 },
      ],
    });
    expect(s.players.every((p) => p.hand.length === 13)).toBe(true);
    expect(s.discardPile).toHaveLength(1);
    expect(s.closedDeck).toHaveLength(52 - 26 - 1);
    const all = [...s.players.flatMap((p) => p.hand), ...s.discardPile, ...s.closedDeck];
    expect(new Set(all).size).toBe(52);
    expect(s.actingSeat).toBe(0);
    expect(s.players.every((p) => p.hasDrawn === false && p.drew === false)).toBe(true);
  });

  it("3 players is the most a single 52-card deck can deal (12 cards stay closed)", () => {
    const s = startHand({
      handId: 1,
      handNo: 1,
      pointValue: 1,
      seats: [0, 1, 2].map((i) => ({ userId: i + 1, seatIndex: i, stack: 100 })),
    });
    expect(s.closedDeck).toHaveLength(12);
    expect(typeof s.discardPile[0]).toBe("string");
  });

  it("refuses to start with fewer than 2 players", () => {
    expect(() =>
      startHand({ handId: 1, handNo: 1, pointValue: 1, seats: [{ userId: 1, seatIndex: 0, stack: 10 }] }),
    ).toThrow(/at least 2/);
  });

  // KNOWN BUG (see docs/game-redesign/rummy-rules-audit.md R-03): the default table has 4 seats and
  // admins can create up to 6, but 4 x 13 = 52 leaves no open card and 5+ players run out of cards.
  // Needs a product decision (cap tables at 3, or add a second deck + jokers). Remove `.fails` once fixed.
  it.fails("deals a legal opening to 4 players", () => {
    const s = startHand({
      handId: 1,
      handNo: 1,
      pointValue: 1,
      seats: [0, 1, 2, 3].map((i) => ({ userId: i + 1, seatIndex: i, stack: 100 })),
    });
    expect(typeof s.discardPile[0]).toBe("string");
  });

  it.todo("printed jokers and a wild joker (not implemented: single deck, no jokers)");
  it.todo("two decks for 3+ players (not implemented)");
});

// ─── Cards and points ───────────────────────────────────────────────────────────

describe("card points and score", () => {
  it("2-9 are face value; 10, J, Q, K and A are 10", () => {
    expect(["2h", "5h", "9h"].map(cardPoint)).toEqual([2, 5, 9]);
    expect(["Th", "Jh", "Qh", "Kh", "Ah"].map(cardPoint)).toEqual([10, 10, 10, 10, 10]);
  });

  it("sums a hand and caps at 80", () => {
    expect(scoreHand(["Ah", "2h", "Td", "9c"])).toBe(31);
    expect(scoreHand(LOW13)).toBe(62);
    expect(cappedScore(79)).toBe(79);
    expect(cappedScore(80)).toBe(80);
    expect(cappedScore(200)).toBe(RUMMY_MAX_POINTS);
  });

  it("drop constants are 20 (first) and 40 (middle), cap 80", () => {
    expect([RUMMY_EARLY_DROP_POINTS, RUMMY_MIDDLE_DROP_POINTS, RUMMY_MAX_POINTS]).toEqual([20, 40, 80]);
  });
});

// ─── Sequences and sets ─────────────────────────────────────────────────────────

describe("pure sequences", () => {
  it("accepts consecutive cards of one suit in any order", () => {
    expect(isPureSequence(["4h", "5h", "6h"])).toBe(true);
    expect(isPureSequence(["6h", "4h", "5h"])).toBe(true);
    expect(isPureSequence(["2d", "3d", "4d", "5d", "6d"])).toBe(true);
    expect(isPureSequence(["Ah", "2h", "3h", "4h", "5h", "6h", "7h", "8h", "9h", "Th", "Jh", "Qh", "Kh"])).toBe(true);
  });

  it("ace is low (A-2-3) or high (Q-K-A, J-Q-K-A)", () => {
    expect(isPureSequence(["Ah", "2h", "3h"])).toBe(true);
    expect(isPureSequence(["Qh", "Kh", "Ah"])).toBe(true);
    expect(isPureSequence(["Jh", "Qh", "Kh", "Ah"])).toBe(true);
  });

  it("rejects wrap-around such as K-A-2", () => {
    expect(isPureSequence(["Kh", "Ah", "2h"])).toBe(false);
    expect(isPureSequence(["Qh", "Kh", "Ah", "2h"])).toBe(false);
  });

  it("rejects short, mixed-suit, gapped and duplicate runs", () => {
    expect(isPureSequence(["4h", "5h"])).toBe(false);
    expect(isPureSequence(["4h", "5h", "6d"])).toBe(false);
    expect(isPureSequence(["4h", "5h", "7h"])).toBe(false);
    expect(isPureSequence(["5h", "5h", "6h"])).toBe(false);
  });

  it.todo("impure sequences with a joker (not implemented: there are no jokers)");
});

describe("sets", () => {
  it("accepts 3 or 4 cards of one rank in different suits", () => {
    expect(isSet(["Ks", "Kd", "Kc"])).toBe(true);
    expect(isSet(["Ks", "Kd", "Kc", "Kh"])).toBe(true);
  });

  it("rejects too few, too many, repeated suits and mixed ranks", () => {
    expect(isSet(["Ks", "Kd"])).toBe(false);
    expect(isSet(["Ks", "Kd", "Kc", "Kh", "Ks"])).toBe(false);
    expect(isSet(["Ks", "Ks", "Kc"])).toBe(false);
    expect(isSet(["Ks", "Kd", "Qc"])).toBe(false);
  });

  it("classifies a meld, or returns null", () => {
    expect(classifyMeld(["4h", "5h", "6h"])).toBe("pure_sequence");
    expect(classifyMeld(["Ks", "Kd", "Kc"])).toBe("set");
    expect(classifyMeld(["4h", "5d", "6h"])).toBeNull();
  });
});

// ─── Declaration validation ─────────────────────────────────────────────────────

describe("validateDeclaration", () => {
  it("accepts 13 cards in valid melds with a pure sequence", () => {
    const r = validateDeclaration(MELDS);
    expect(r.valid).toBe(true);
    expect(r.pureSequences).toBe(3);
  });

  it("requires exactly 13 melded cards", () => {
    expect(validateDeclaration(MELDS.slice(0, 3)).valid).toBe(false); // 9
    expect(validateDeclaration([...MELDS, ["2s", "2d", "2c"]]).valid).toBe(false); // 16
    expect(validateDeclaration([...MELDS, ["2s"]]).reason).toMatch(/exactly 13/);
  });

  it("rejects a group that is neither a sequence nor a set", () => {
    const bad = [["Ah", "2h", "3d"], ...MELDS.slice(1)];
    expect(validateDeclaration(bad).reason).toMatch(/Invalid meld/);
  });

  it("requires at least one pure sequence", () => {
    const setsOnly = [["Ks", "Kd", "Kc"], ["Qs", "Qd", "Qc"], ["Js", "Jd", "Jc"], ["Ts", "Td", "Tc", "Th"]];
    expect(validateDeclaration(setsOnly).reason).toMatch(/pure sequence/);
  });

  // CURRENT BEHAVIOUR, needs product decision (audit R-09): Indian rummy normally needs TWO sequences, one pure.
  it("CURRENT: one pure sequence plus sets is accepted (no second sequence required)", () => {
    const oneSeq = [["4h", "5h", "6h"], ["Ks", "Kd", "Kc"], ["Qs", "Qd", "Qc"], ["Js", "Jd", "Jc", "Jh"]];
    expect(validateDeclaration(oneSeq).valid).toBe(true);
  });
});

// ─── Turn, draw, discard ────────────────────────────────────────────────────────

describe("turn, draw and discard validation", () => {
  const two = () => table([{ userId: 1, seatIndex: 0, hand: [...LOW13] }, { userId: 2, seatIndex: 1, hand: [...LOW13] }]);

  it("rejects actions out of turn, from strangers, after the hand ended, and unknown types", () => {
    expect(applyAction(two(), 2, { type: "draw_closed" })).toEqual({ ok: false, error: "Not your turn" });
    expect(applyAction(two(), 99, { type: "draw_closed" })).toEqual({ ok: false, error: "Player not in hand" });
    expect(applyAction({ ...two(), phase: "ended" }, 1, { type: "draw_closed" }).ok).toBe(false);
    expect(applyAction(two(), 1, { type: "bogus" as never })).toEqual({ ok: false, error: "Unknown action type" });
  });

  it("draw_closed takes the top closed card; a second draw is rejected", () => {
    const s = two();
    const r = applyAction(s, 1, { type: "draw_closed" });
    expect(r.ok).toBe(true);
    expect(s.players[0]!.hand).toHaveLength(14);
    expect(s.players[0]!.hand.at(-1)).toBe("3s");
    expect(s.closedDeck).toHaveLength(6);
    expect(applyAction(s, 1, { type: "draw_closed" })).toEqual({ ok: false, error: "Already drew this turn" });
    expect(applyAction(s, 1, { type: "draw_open" })).toEqual({ ok: false, error: "Already drew this turn" });
  });

  it("draw_open takes the top of the discard pile", () => {
    const s = two();
    applyAction(s, 1, { type: "draw_open" });
    expect(s.players[0]!.hand.at(-1)).toBe("Jc");
    expect(s.discardPile).toEqual([]);
    const t = two();
    t.discardPile = [];
    expect(applyAction(t, 1, { type: "draw_open" })).toEqual({ ok: false, error: "Discard pile is empty" });
  });

  it("must draw before discarding, and can only discard a card in hand", () => {
    const s = two();
    expect(applyAction(s, 1, { type: "discard", card: "2s" })).toEqual({ ok: false, error: "Must draw before discarding" });
    applyAction(s, 1, { type: "draw_closed" });
    expect(applyAction(s, 1, { type: "discard" }).ok).toBe(false);
    expect(applyAction(s, 1, { type: "discard", card: "Ah" }).ok).toBe(false);
  });

  it("discard puts the card on the pile and passes the turn", () => {
    const s = two();
    applyAction(s, 1, { type: "draw_closed" });
    const r = applyAction(s, 1, { type: "discard", card: "2s" });
    expect(r.ok).toBe(true);
    expect(s.discardPile.at(-1)).toBe("2s");
    expect(s.players[0]!.hand).toHaveLength(13);
    expect(s.actingSeat).toBe(1);
    expect(s.players[0]!.drew).toBe(false);
    expect(s.players[0]!.hasDrawn).toBe(true);
  });

  it("turn order skips dropped seats", () => {
    const s = table(
      [
        { userId: 1, seatIndex: 0, hand: [...LOW13] },
        { userId: 2, seatIndex: 1, dropped: true, dropPenalty: 20 },
        { userId: 3, seatIndex: 2, hand: [...LOW13] },
      ],
      { actingSeat: 0 },
    );
    applyAction(s, 1, { type: "draw_closed" });
    applyAction(s, 1, { type: "discard", card: "2s" });
    expect(s.actingSeat).toBe(2);
  });

  it("an empty closed deck is rebuilt from the discards, keeping the top card open", () => {
    const s = two();
    s.closedDeck = [];
    s.discardPile = ["2c", "3c", "4c"];
    expect(applyAction(s, 1, { type: "draw_closed" }).ok).toBe(true);
    expect(s.discardPile).toEqual(["4c"]);
    expect(s.closedDeck).toHaveLength(1);
    expect(["2c", "3c"]).toContain(s.players[0]!.hand.at(-1));
  });

  it("with nothing left to draw the action is rejected", () => {
    const s = two();
    s.closedDeck = [];
    s.discardPile = ["2c"];
    expect(applyAction(s, 1, { type: "draw_closed" })).toEqual({ ok: false, error: "No cards left to draw" });
  });
});

// ─── Drops ──────────────────────────────────────────────────────────────────────

describe("drop", () => {
  const three = () =>
    table(
      [0, 1, 2].map((i) => ({ userId: i + 1, seatIndex: i, hand: [...LOW13] })),
      { closedDeck: ["9s", "8s", "7s", "6s", "5s", "4s", "3s", "2c", "3c", "4c"] },
    );

  it("a first drop before any draw costs 20", () => {
    const s = three();
    expect(applyAction(s, 1, { type: "drop" }).ok).toBe(true);
    expect(s.players[0]!.dropPenalty).toBe(20);
  });

  it("dropping after drawing in the same turn costs 40", () => {
    const s = three();
    applyAction(s, 1, { type: "draw_closed" });
    applyAction(s, 1, { type: "drop" });
    expect(s.players[0]!.dropPenalty).toBe(40);
  });

  it("dropping at the start of a LATER turn is a middle drop (40), not a first drop", () => {
    const s = three();
    for (const uid of [1, 2, 3]) {
      applyAction(s, uid, { type: "draw_closed" });
      applyAction(s, uid, { type: "discard", card: s.players[uid - 1]!.hand.at(-1)! });
    }
    expect(s.actingSeat).toBe(0);
    expect(s.players[0]!.drew).toBe(false); // new turn, not yet drawn
    applyAction(s, 1, { type: "drop" });
    expect(s.players[0]!.dropPenalty).toBe(40);
  });

  it("dropPenaltyFor reads both flags", () => {
    expect(dropPenaltyFor({ drew: false, hasDrawn: false })).toBe(20);
    expect(dropPenaltyFor({ drew: true, hasDrawn: false })).toBe(40);
    expect(dropPenaltyFor({ drew: false, hasDrawn: true })).toBe(40);
    expect(dropPenaltyFor({ drew: false })).toBe(20);
  });

  it("the turn passes to the NEXT seat when the acting player drops", () => {
    const s = table([0, 1, 2, 3].map((i) => ({ userId: i + 1, seatIndex: i, hand: [...LOW13] })), { actingSeat: 2 });
    applyAction(s, 3, { type: "drop" });
    expect(s.actingSeat).toBe(3); // was wrongly seat 0
  });

  it("the turn wraps round after the last seat drops", () => {
    const s = table([0, 1, 2, 3].map((i) => ({ userId: i + 1, seatIndex: i, hand: [...LOW13] })), { actingSeat: 3 });
    applyAction(s, 4, { type: "drop" });
    expect(s.actingSeat).toBe(0);
  });

  it("when only one player is left they win and the dropper pays the drop points", () => {
    const s = table([{ userId: 1, seatIndex: 0, hand: [...LOW13] }, { userId: 2, seatIndex: 1, hand: [...LOW13] }]);
    const r = applyAction(s, 1, { type: "drop" });
    expect(r.ok && r.handOver).toBe(true);
    expect(s.winnerId).toBe(2);
    expect(s.phase).toBe("ended");
    expect(r.ok && r.result?.losers).toEqual([{ userId: 1, rawPoints: 20, cappedPoints: 20, loss: 20 }]);
    expect(s.players.map((p) => p.stack)).toEqual([480, 520]);
  });

  it("a drop in a 3-player hand leaves the hand running", () => {
    const s = three();
    const r = applyAction(s, 1, { type: "drop" });
    expect(r.ok && r.handOver).toBe(false);
    expect(s.phase).toBe("playing");
  });
});

// ─── Declaring and settlement ───────────────────────────────────────────────────

describe("declare and settle", () => {
  /** Player 1 holds the 13 melded cards, draws "2s" (closed deck top) and declares. */
  const declaring = (loserHand = [...LOW13], loserStack = 500) =>
    table(
      [
        { userId: 1, seatIndex: 0, hand: [...MELDED] },
        { userId: 2, seatIndex: 1, hand: loserHand, stack: loserStack },
      ],
      { closedDeck: ["2s"] },
    );

  it("a valid declaration after a draw wins; the spare card is discarded", () => {
    const s = declaring();
    expect(applyAction(s, 1, { type: "draw_closed" }).ok).toBe(true);
    const r = applyAction(s, 1, { type: "declare", melds: MELDS });
    expect(r.ok && r.handOver).toBe(true);
    expect(s.winnerId).toBe(1);
    expect(s.phase).toBe("ended");
    expect(s.discardPile.at(-1)).toBe("2s");
    expect(s.players[0]!.declaredValid).toBe(true);
    expect(s.players[0]!.finalPoints).toBe(0);
  });

  it("loser pays their hand points x point value to the winner", () => {
    const s = declaring();
    applyAction(s, 1, { type: "draw_closed" });
    const r = applyAction(s, 1, { type: "declare", melds: MELDS });
    expect(r.ok && r.result).toEqual({
      winnerId: 1,
      winnerGain: 62,
      losers: [{ userId: 2, rawPoints: 62, cappedPoints: 62, loss: 62 }],
    });
    expect(s.players.map((p) => p.stack)).toEqual([562, 438]);
  });

  it("point value scales the payment", () => {
    const s = { ...declaring(), pointValue: 0.5 };
    applyAction(s, 1, { type: "draw_closed" });
    applyAction(s, 1, { type: "declare", melds: MELDS });
    expect(s.players.map((p) => p.stack)).toEqual([531, 469]);
  });

  it("a loser's points are capped at 80", () => {
    const high = ["Ks", "Qs", "Js", "Ts", "9s", "Kd", "Qd", "Jd", "Td", "9d", "Kc", "Qc", "Jc"];
    const s = declaring(high);
    applyAction(s, 1, { type: "draw_closed" });
    const r = applyAction(s, 1, { type: "declare", melds: MELDS });
    expect(scoreHand(high)).toBe(128);
    expect(r.ok && r.result?.losers[0]).toMatchObject({ rawPoints: 128, cappedPoints: 80, loss: 80 });
  });

  it("chips are conserved when the loser's stack is smaller than the loss", () => {
    const s = declaring(["Ks", "Qs", "Js", "Ts", "9s", "Kd", "Qd", "Jd", "Td", "9d", "Kc", "Qc", "Jc"], 20);
    const before = sum(s);
    applyAction(s, 1, { type: "draw_closed" });
    const r = applyAction(s, 1, { type: "declare", melds: MELDS });
    expect(sum(s)).toBe(before); // was +60 minted chips
    expect(r.ok && r.result).toMatchObject({ winnerGain: 20, losers: [{ loss: 20 }] });
    expect(s.players.map((p) => p.stack)).toEqual([520, 0]);
  });

  it("chips are conserved across a 3-player hand with a dropper", () => {
    const s = table(
      [
        { userId: 1, seatIndex: 0, hand: [...MELDED] },
        { userId: 2, seatIndex: 1, hand: [...LOW13] },
        { userId: 3, seatIndex: 2, dropped: true, dropPenalty: 20, stack: 10 },
      ],
      { closedDeck: ["2s"] },
    );
    const before = sum(s);
    applyAction(s, 1, { type: "draw_closed" });
    applyAction(s, 1, { type: "declare", melds: MELDS });
    expect(sum(s)).toBe(before);
    expect(s.players.map((p) => p.stack)).toEqual([500 + 62 + 10, 438, 0]);
  });

  it("an invalid declaration is rejected and changes nothing (no penalty)", () => {
    const s = declaring();
    applyAction(s, 1, { type: "draw_closed" });
    const bad = [[...MELDED.slice(0, 3)], MELDED.slice(3, 6), MELDED.slice(6, 9), ["Ks", "Kd", "Kc"]]; // only 12
    const r = applyAction(s, 1, { type: "declare", melds: bad });
    expect(r.ok).toBe(false);
    expect(s.phase).toBe("playing");
    expect(s.players[0]!.hand).toHaveLength(14);
    expect(s.players[0]!.declaredValid).toBe(false);
  });

  it("cannot declare before drawing, out of turn, or with cards that are not in the hand", () => {
    expect(applyAction(declaring(), 1, { type: "declare", melds: MELDS })).toEqual({ ok: false, error: "Must draw before declaring" });
    const s = declaring();
    expect(applyAction(s, 2, { type: "declare", melds: MELDS })).toEqual({ ok: false, error: "Not your turn" });
    applyAction(s, 1, { type: "draw_closed" });
    const fake = [["Qh", "Jh", "Th"], ...MELDS.slice(1)];
    expect(applyAction(s, 1, { type: "declare", melds: fake })).toEqual({ ok: false, error: "Card Qh not in your hand" });
    expect(applyAction(s, 1, { type: "declare" }).ok).toBe(false);
  });

  it("a card cannot be melded twice", () => {
    const s = declaring();
    applyAction(s, 1, { type: "draw_closed" });
    const twice = [MELDS[0]!, MELDS[0]!, MELDS[2]!, MELDS[3]!];
    expect(applyAction(s, 1, { type: "declare", melds: twice }).ok).toBe(false);
  });

  // CURRENT BEHAVIOUR, needs product decision (audit R-10): losers never get to arrange their cards, so a loser
  // holding a valid pure sequence and sets still pays the FULL value of all 13 cards.
  it("CURRENT: a loser's melds do not reduce their points", () => {
    const s = declaring([...MELDED]);
    applyAction(s, 1, { type: "draw_closed" });
    const r = applyAction(s, 1, { type: "declare", melds: MELDS });
    expect(r.ok && r.result?.losers[0]?.rawPoints).toBe(scoreHand(MELDED));
  });

  it.todo("invalid declaration penalty (standard rule: 80 points); today it is only rejected");
  it.todo("loser arrangement phase: score only unmelded cards after a show");
});

// ─── Timeout ────────────────────────────────────────────────────────────────────

describe("turn timeout", () => {
  it("auto-draws from the closed deck and discards that same card, then passes the turn", () => {
    const s = table([{ userId: 1, seatIndex: 0, hand: [...LOW13] }, { userId: 2, seatIndex: 1, hand: [...LOW13] }]);
    const r = applyTimeoutSkip(s, 1);
    expect(r.ok).toBe(true);
    expect(s.players[0]!.hand).toEqual(LOW13);
    expect(s.discardPile.at(-1)).toBe("3s");
    expect(s.actingSeat).toBe(1);
    expect(s.players[0]!.hasDrawn).toBe(true);
  });

  it("if the player already drew, the last card in hand goes to the pile", () => {
    const s = table([{ userId: 1, seatIndex: 0, hand: [...LOW13, "Kh"], drew: true }, { userId: 2, seatIndex: 1, hand: [...LOW13] }]);
    applyTimeoutSkip(s, 1);
    expect(s.discardPile.at(-1)).toBe("Kh");
    expect(s.players[0]!.hand).toHaveLength(13);
    expect(s.actingSeat).toBe(1);
  });

  it("drops the player when no card can be drawn", () => {
    const s = table([{ userId: 1, seatIndex: 0, hand: [...LOW13] }, { userId: 2, seatIndex: 1, hand: [...LOW13] }], {
      closedDeck: [],
      discardPile: ["2c"],
    });
    const r = applyTimeoutSkip(s, 1);
    expect(r.ok && r.handOver).toBe(true);
    expect(s.players[0]!.dropped).toBe(true);
  });

  it("rejects a timeout for a player whose turn it is not", () => {
    const s = table([{ userId: 1, seatIndex: 0, hand: [...LOW13] }, { userId: 2, seatIndex: 1, hand: [...LOW13] }]);
    expect(applyTimeoutSkip(s, 2)).toEqual({ ok: false, error: "Not your turn" });
  });

  it.todo("auto-drop after N consecutive timeouts (not implemented: a silent player is skipped forever)");
});

// ─── Private state ──────────────────────────────────────────────────────────────

describe("publicPlayerView (private cards)", () => {
  const p = player({ userId: 1, seatIndex: 0, hand: ["Ah", "2h"], stack: 123 });

  it("shows your own hand and stack, but only a card count for others", () => {
    const self = publicPlayerView(p, 1, false);
    expect(self.hand).toEqual(["Ah", "2h"]);
    expect(self.stack).toBe(123);
    const other = publicPlayerView(p, 2, false);
    expect(other.hand).toBeNull();
    expect(other.cardCount).toBe(2);
    expect(other.stack).toBe(0);
    expect(JSON.stringify(other)).not.toMatch(/Ah|2h/);
  });

  it("a spectator (no viewer) sees no cards; everyone sees hands once the hand is over", () => {
    expect(publicPlayerView(p, null, false).hand).toBeNull();
    expect(publicPlayerView(p, 2, true).hand).toEqual(["Ah", "2h"]);
  });
});
