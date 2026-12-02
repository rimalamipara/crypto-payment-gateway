import { describe, expect, it } from "vitest";

import { WalletService } from "./wallet.service.ts";

const row = { id: 7, userId: 1, balanceUsd: "0", vaultUsd: "0", currency: "USD", updatedAt: "now" };

/** Fake DB: the wallet does not exist when we look, and another request creates it before our insert. */
function fakePrisma(createFails: boolean) {
  let reads = 0;
  const Wallet = {
    where: () => ({ first: async () => (++reads === 1 ? null : row) }),
    create: async () => {
      if (createFails) throw new Error('duplicate key value violates unique constraint "Wallet_userId_key"');
      return row;
    },
  };
  return { client: { orm: { public: { Wallet } } } } as never;
}

describe("getOrCreateWallet", () => {
  it("returns the wallet a parallel request just created instead of failing", async () => {
    const wallet = await new WalletService(fakePrisma(true)).getOrCreateWallet(1);
    expect(wallet.id).toBe(7);
  });

  it("rethrows when the insert fails and there is still no wallet", async () => {
    const prisma = { client: { orm: { public: { Wallet: {
      where: () => ({ first: async () => null }),
      create: async () => { throw new Error("db down"); },
    } } } } } as never;
    await expect(new WalletService(prisma).getOrCreateWallet(1)).rejects.toThrow("db down");
  });
});
