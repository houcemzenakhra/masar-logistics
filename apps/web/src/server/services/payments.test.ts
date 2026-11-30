import { createHmac } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "../auth";
import { memoryDb, type DB } from "../db";
import { ledgerLines, merchants, parcels, payments, users } from "../schema";
import { seedReference } from "../seed";
import { deliver } from "./delivery";
import { acct, balance } from "./ledger";
import { createParcel, transition, type Actor } from "./parcels";
import { canPrepay, markPaid, markRefunded, provider, recordSettlement, startParcelPayment, startWalletPayment, syncPayment, verifyChargily, type Provider } from "./payments";
import { setRiskPolicy } from "./risk";

let db: DB;
let admin: Actor, hub: Actor, courier: Actor, merchant: Actor;
let merchantId: string;
const urls = { base: "https://masar.test", locale: "fr" as const };
const ledgerSum = async () => (await db.select({ s: sql<number>`coalesce(sum(${ledgerLines.amount}),0)::int` }).from(ledgerLines))[0].s;

/** A stand-in for Chargily: checkouts are paid when the test says so. */
let made = 0;
function fake(): Provider & { paid: Set<string>; ids: string[]; made: { amount: number; successUrl: string; webhookUrl: string }[] } {
  const ids: string[] = [];
  const paid = new Set<string>();
  const list: { amount: number; successUrl: string; webhookUrl: string }[] = [];
  const amounts = new Map<string, number>();
  return {
    name: "chargily",
    livemode: false,
    paid,
    made: list,
    ids,
    async create(i) {
      const id = `chk_${++made}`;
      ids.push(id);
      list.push(i);
      amounts.set(id, i.amount);
      return { id, url: `https://pay.chargily.net/test/checkout/${id}` };
    },
    async status(id) {
      return { status: paid.has(id) ? "paid" : "pending", amount: amounts.get(id) ?? 0 };
    },
  };
}

beforeAll(async () => {
  db = await memoryDb();
  const hubId = await seedReference(db);
  await setRiskPolicy(db, { enabled: false, confirmAt: 40, holdAt: 70 });
  const [m] = await db.insert(merchants).values({ name: "Shop", phone: "0550 00 00 01", wilayaId: 16 }).returning();
  merchantId = m.id;
  const pw = await hashPassword("x");
  const mk = async (role: Actor["role"], email: string, h: string | null, mid: string | null = null): Promise<Actor> => {
    const [u] = await db.insert(users).values({ name: email, email, role, passwordHash: pw, merchantId: mid, hubId: h }).returning();
    return { userId: u.id, role, merchantId: mid, hubId: h };
  };
  admin = await mk("admin", "a@x", null);
  hub = await mk("hub", "h@x", hubId.ALG);
  courier = await mk("courier", "c@x", hubId.ALG);
  merchant = await mk("merchant", "m@x", null, m.id);
});
afterEach(() => {
  delete process.env.PAYMENTS_DEMO;
  delete process.env.CHARGILY_SECRET_KEY;
});

const order = (cod = 5000) => createParcel(db, { merchantId, recipientName: "Rym", recipientPhone: "0550 12 34 56", destWilayaId: 16, communeId: 1601, address: "Rue", weightKg: 1, codAmount: cod, allowPartial: true }, merchant);
const toDoor = async (id: string) => {
  await transition(db, { parcelId: id, to: "pickup_assigned", actor: admin, courierId: courier.userId });
  await transition(db, { parcelId: id, to: "picked_up", actor: courier });
  await transition(db, { parcelId: id, to: "at_origin_hub", actor: hub });
  await transition(db, { parcelId: id, to: "out_for_delivery", actor: admin, courierId: courier.userId });
};

describe("card payments", () => {
  it("are off without a key, and demo only when asked for", () => {
    expect(provider(db)).toBeNull();
    process.env.PAYMENTS_DEMO = "1";
    expect(provider(db)?.name).toBe("demo");
    process.env.CHARGILY_SECRET_KEY = "test_sk_x";
    expect(provider(db)).toMatchObject({ name: "chargily", livemode: false });
  });

  it("checks the webhook signature", () => {
    const body = JSON.stringify({ type: "checkout.paid", data: { id: "chk_1" } });
    const sig = createHmac("sha256", "test_sk_x").update(body).digest("hex");
    expect(verifyChargily(body, sig, "test_sk_x")).toBe(true);
    expect(verifyChargily(body + " ", sig, "test_sk_x")).toBe(false);
    expect(verifyChargily(body, "00", "test_sk_x")).toBe(false);
    expect(verifyChargily(body, null, "test_sk_x")).toBe(false);
  });

  it("lets the recipient pay before delivery: nothing to collect, merchant owed the same", async () => {
    const pv = fake();
    const p = await order();
    const a = await startParcelPayment(db, p.id, urls, pv);
    expect(pv.made[0]).toMatchObject({ amount: 5000, successUrl: `https://masar.test/track/${p.tracking}?payment=done`, webhookUrl: "https://masar.test/api/payments/chargily" });
    // Asking again reuses the open checkout.
    expect((await startParcelPayment(db, p.id, urls, pv)).url).toBe(a.url);
    expect(pv.made).toHaveLength(1);

    // Not paid yet: syncing changes nothing.
    expect((await syncPayment(db, a.id, pv))?.status).toBe("pending");
    pv.paid.add(pv.ids[0]);
    await expect(markPaid(db, pv.ids[0], 4000)).rejects.toThrow(/does not match/);
    expect((await syncPayment(db, a.id, pv))?.status).toBe("paid");
    await markPaid(db, pv.ids[0], 5000); // the webhook arriving later books nothing twice

    const [after] = await db.select().from(parcels).where(eq(parcels.id, p.id));
    expect([after.codAmount, after.prepaidAmount, after.allowPartial]).toEqual([0, 5000, false]);
    expect(canPrepay(after)).toBe(false);
    expect(await balance(db, acct.cardClearing)).toBe(5000);

    await toDoor(p.id);
    await deliver(db, { parcelId: p.id, actor: courier });
    // Courier collected nothing; merchant is owed 5000 minus the fee, as with cash.
    expect(await balance(db, acct.courier(courier.userId))).toBe(0);
    expect(-(await balance(db, acct.merchant(merchantId)))).toBe(5000 - after.deliveryFee);
    expect(await ledgerSum()).toBe(0);
  });

  it("owes the money back when a prepaid parcel comes back, and when payment lands too late", async () => {
    const pv = fake();
    const p = await order(3000);
    await startParcelPayment(db, p.id, urls, pv);
    const id = pv.ids[0];
    pv.paid.add(id);
    await markPaid(db, id, 3000);
    await toDoor(p.id);
    await transition(db, { parcelId: p.id, to: "attempt_failed", actor: courier, reason: "refused" });
    const [pay] = await db.select().from(payments).where(eq(payments.parcelId, p.id));
    expect(pay.status).toBe("refund_due");
    const owedBefore = await balance(db, acct.merchant(merchantId));
    await expect(markRefunded(db, pay.id, merchant)).rejects.toThrow(/operations/);
    await markRefunded(db, pay.id, admin, "CHG-123");
    expect((await balance(db, acct.merchant(merchantId))) - owedBefore).toBe(3000);
    await expect(markRefunded(db, pay.id, admin)).rejects.toThrow(/not waiting/);

    // Paid while the courier was delivering for cash.
    const q = await order(2000);
    const pv2 = fake();
    await startParcelPayment(db, q.id, urls, pv2);
    await toDoor(q.id);
    await deliver(db, { parcelId: q.id, actor: courier });
    expect((await markPaid(db, pv2.ids[0], 2000)).status).toBe("refund_due");
    expect(await ledgerSum()).toBe(0);
  });

  it("lets a merchant add money, and records Chargily's payout with its fee", async () => {
    const pv = fake();
    await expect(startWalletPayment(db, merchantId, 50, merchant, urls, pv)).rejects.toThrow(/between/);
    await expect(startWalletPayment(db, merchantId, 1000, admin, urls, pv)).rejects.toThrow(/Not allowed/);
    const w = await startWalletPayment(db, merchantId, 1000, merchant, urls, pv);
    expect(pv.made[0].successUrl).toBe("https://masar.test/merchant/wallet?payment=done");
    const before = await balance(db, acct.merchant(merchantId));
    pv.paid.add(pv.ids[0]);
    await syncPayment(db, w.id, pv);
    expect(before - (await balance(db, acct.merchant(merchantId)))).toBe(1000);

    const clearing = await balance(db, acct.cardClearing);
    await expect(recordSettlement(db, { received: clearing + 1, fee: 0, reference: "X" }, admin)).rejects.toThrow(/waiting/);
    await expect(recordSettlement(db, { received: 100, fee: 0, reference: " " }, admin)).rejects.toThrow(/reference/);
    await recordSettlement(db, { received: clearing - 150, fee: 150, reference: "VIR 2026-11" }, admin);
    expect(await balance(db, acct.cardClearing)).toBe(0);
    expect(await balance(db, acct.companyBank)).toBe(clearing - 150);
    expect(await ledgerSum()).toBe(0);
  });

  it("does not take card payments for prepaid, tiny or finished orders", async () => {
    const pv = fake();
    const free = await order(0);
    await expect(startParcelPayment(db, free.id, urls, pv)).rejects.toThrow(/no longer/);
    await expect(startParcelPayment(db, free.id, urls, null)).rejects.toThrow(/not available/);
  });
});
