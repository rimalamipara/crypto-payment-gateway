import { describe, expect, it } from "vitest";

import { oneAtATime } from "./one-at-a-time.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("oneAtATime", () => {
  it("runs calls for the same key in order, never overlapping", async () => {
    const chains = new Map<number, Promise<unknown>>();
    const log: string[] = [];
    const job = (name: string, ms: number) => async () => {
      log.push(`${name}:start`);
      await sleep(ms);
      log.push(`${name}:end`);
    };
    await Promise.all([
      oneAtATime(chains, 1, job("a", 30)),
      oneAtATime(chains, 1, job("b", 1)),
      oneAtATime(chains, 1, job("c", 1)),
    ]);
    expect(log).toEqual(["a:start", "a:end", "b:start", "b:end", "c:start", "c:end"]);
    expect(chains.size).toBe(0);
  });

  it("a failed call does not block the next one", async () => {
    const chains = new Map<number, Promise<unknown>>();
    const failing = oneAtATime(chains, 1, async () => {
      throw new Error("boom");
    });
    const next = oneAtATime(chains, 1, async () => "ok");
    await expect(failing).rejects.toThrow("boom");
    await expect(next).resolves.toBe("ok");
  });

  it("different keys run in parallel", async () => {
    const chains = new Map<number, Promise<unknown>>();
    const started: number[] = [];
    const slow = (k: number) => async () => {
      started.push(k);
      await sleep(20);
    };
    const all = Promise.all([oneAtATime(chains, 1, slow(1)), oneAtATime(chains, 2, slow(2))]);
    await sleep(5);
    expect(started.sort()).toEqual([1, 2]);
    await all;
  });
});
