import { beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "../auth";
import { memoryDb, type DB } from "../db";
import { merchants, parcelEvents, users } from "../schema";
import { seedReference } from "../seed";
import { deliver } from "./delivery";
import { courierCash } from "./ledger";
import { cashLimitOf, couriersWithCash, courierEarnings, getPayRates, paySheet, receiveCash, recordPay, setCourierCashLimit, setPayRates } from "./money";
import { createParcel, transition, type Actor } from "./parcels";
import { setRiskPolicy } from "./risk";

let db: DB;
let admin: Actor, hub: Actor, courier: Actor, merchant: Actor;
let merchantId: string;
const month = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Algiers", year: "numeric", month: "2-digit" }).format(new Date());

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

const order = (cod: number, wilaya = 16) => createParcel(db, { merchantId, recipientName: "Rym", recipientPhone: "0550 12 34 56", destWilayaId: wilaya, commune: "Centre", address: "Rue", weightKg: 1, codAmount: cod }, merchant);
const out = async (id: string) => {
  await transition(db, { parcelId: id, to: "pickup_assigned", actor: admin, courierId: courier.userId });
  await transition(db, { parcelId: id, to: "picked_up", actor: courier });
  await transition(db, { parcelId: id, to: "at_origin_hub", actor: hub });
  await transition(db, { parcelId: id, to: "out_for_delivery", actor: admin, courierId: courier.userId });
};

describe("cash limit", () => {
  it("stops new cash deliveries once a courier holds their limit, until the cash is handed in", async () => {
    await setPayRates(db, { ...(await getPayRates(db)), cashLimit: 8000 });
    const a = await order(5000);
    await out(a.id);
    await deliver(db, { parcelId: a.id, actor: courier });
    const b = await order(4000);
    await out(b.id); // 5000 held: under the limit
    await deliver(db, { parcelId: b.id, actor: courier });
    expect(await courierCash(db, courier.userId)).toBe(9000);

    const c = await order(3000);
    await expect(out(c.id)).rejects.toThrow(/holds 9,000 DZD, the limit is 8,000 DZD/);
    // A prepaid parcel carries no cash: it can still go out.
    const free = await order(0);
    await out(free.id);

    // A higher limit for this courier only.
    await setCourierCashLimit(db, courier.userId, 20_000);
    expect(await cashLimitOf(db, courier.userId)).toBe(20_000);
    expect((await couriersWithCash(db)).find((x) => x.id === courier.userId)).toMatchObject({ cash: 9000, limit: 20_000 });
    await setCourierCashLimit(db, courier.userId, null);
    await receiveCash(db, { courierId: courier.userId, counted: 9000 }, hub);
    await transition(db, { parcelId: c.id, to: "out_for_delivery", actor: admin, courierId: courier.userId });
    await expect(setCourierCashLimit(db, admin.userId, 5)).rejects.toThrow(/not found/);
  });
});

describe("pay for far deliveries and the courier's view", () => {
  it("adds the zone extra per delivery and shows earnings to the courier", async () => {
    await setPayRates(db, { perDelivery: 150, perPickup: 50, bonusThreshold: 90, bonus: 3000, extraHighlands: 50, extraSouth: 200, cashLimit: 0 });
    // Deliveries to Djelfa (highlands) and Ouargla (south), recorded as the courier's.
    for (const w of [17, 17, 30]) {
      const p = await order(1000, w);
      await db.insert(parcelEvents).values({ parcelId: p.id, status: "delivered", actorId: courier.userId });
    }
    const [row] = await paySheet(db, month, courier.userId);
    expect(row.far).toEqual({ highlands: 2, south: 1 });
    expect(row.zoneExtra).toBe(2 * 50 + 200);
    expect(row.total).toBe(row.base + row.zoneExtra + row.bonus - row.deductions);

    const e = await courierEarnings(db, courier.userId, month);
    expect(e.sheet.total).toBe(row.total);
    expect(e.cashLimit).toBe(0);
    expect(e.history).toEqual([]);
    await recordPay(db, month, courier.userId, admin);
    const after = await courierEarnings(db, courier.userId, month);
    expect(after.sheet).toMatchObject({ paid: true, zoneExtra: 300 });
    expect(after.history[0]).toMatchObject({ month, total: row.total });
  });
});
