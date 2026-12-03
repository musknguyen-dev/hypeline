import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import nacl from "tweetnacl";
import { notional, orderHash, orderMessage, orderMessageBytes, validateOrder, type Order } from "../src/orders";

/** Golden vectors: the Rust program and engine read the same file and must match byte for byte. */
const vectors = JSON.parse(readFileSync(new URL("./order-vectors.json", import.meta.url), "utf8")) as {
  order: Omit<Order, "size"> & { size: string };
  message: string;
  hash: string;
  notionalUp: string;
  notionalDown: string;
}[];

const base: Order = { side: "BUY", outcome: "YES", size: 20_000_000n, price: 57, marketId: 20, expiry: 1796300000, nonce: 0, salt: 1 };

describe("order format", () => {
  it.each(vectors.map((v) => [v.message, v] as const))("golden: %s", (_m, v) => {
    const o: Order = { ...v.order, size: BigInt(v.order.size) };
    expect(orderMessage(o)).toBe(v.message);
    expect(orderHash(o)).toBe(v.hash);
    expect(notional(o.size, o.price, true).toString()).toBe(v.notionalUp);
    expect(notional(o.size, o.price, false).toString()).toBe(v.notionalDown);
  });

  it("stays short enough to fit several signed orders in one transaction", () => {
    for (const v of vectors) expect(new TextEncoder().encode(v.message).length).toBeLessThanOrEqual(80);
  });

  it("any field change changes the hash", () => {
    const h = orderHash(base);
    for (const patch of [{ price: 58 }, { size: 20_000_001n }, { side: "SELL" as const }, { outcome: "NO" as const }, { marketId: 21 }, { expiry: 1796300001 }, { nonce: 1 }, { salt: 2 }])
      expect(orderHash({ ...base, ...patch })).not.toBe(h);
  });

  it("a wallet signature over the message verifies with ed25519", () => {
    const kp = nacl.sign.keyPair();
    const msg = orderMessageBytes(base);
    const sig = nacl.sign.detached(msg, kp.secretKey);
    expect(nacl.sign.detached.verify(msg, sig, kp.publicKey)).toBe(true);
    expect(nacl.sign.detached.verify(orderMessageBytes({ ...base, price: 58 }), sig, kp.publicKey)).toBe(false);
  });

  it("validation rejects out-of-range fields", () => {
    expect(validateOrder(base)).toBeNull();
    expect(validateOrder({ ...base, price: 0 })).toBe("bad_price");
    expect(validateOrder({ ...base, price: 100 })).toBe("bad_price");
    expect(validateOrder({ ...base, price: 57.5 })).toBe("bad_price");
    expect(validateOrder({ ...base, size: 999_999n })).toBe("bad_size");
    expect(validateOrder({ ...base, salt: 2 ** 32 })).toBe("bad_salt");
    expect(validateOrder({ ...base, marketId: 0 })).toBe("bad_market");
  });

  it("notional rounds in favour of the counterparty", () => {
    // 1.500001 shares at 1¢ = 0.01500001 USDC → 15000.01 raw: buyer pays 15001, seller receives 15000
    expect(notional(1_500_001n, 1, true)).toBe(15001n);
    expect(notional(1_500_001n, 1, false)).toBe(15000n);
  });
});
