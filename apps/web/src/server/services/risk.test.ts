import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "../auth";
import { memoryDb, type DB } from "../db";
import { addressLookups, merchants, notifications, parcels, users } from "../schema";
import { seedReference } from "../seed";
import { readAddress, type AiReader } from "./address";
import { waiting } from "./dispatch";
import { checkRecords } from "./imports";
import { createParcel, transition, type Actor, type NewParcel } from "./parcels";
import { getRiskPolicy, heldOrders, releaseHold, riskOutcomes, scoreRisk, setRiskPolicy } from "./risk";

let db: DB;
let admin: Actor, merchant: Actor, other: Actor, courier: Actor;
let merchantId: string, otherId: string;

beforeAll(async () => {
  db = await memoryDb();
  const hubId = await seedReference(db);
  const [m] = await db.insert(merchants).values({ name: "Shop", phone: "0550 00 00 01", wilayaId: 16, address: "1 rue Didouche" }).returning();
  const [o] = await db.insert(merchants).values({ name: "Other", phone: "0550 00 00 02", wilayaId: 16 }).returning();
  merchantId = m.id;
  otherId = o.id;
  const pw = await hashPassword("x");
  const mk = async (role: Actor["role"], email: string, h: string | null, mid: string | null = null): Promise<Actor> => {
    const [u] = await db.insert(users).values({ name: email, email, role, passwordHash: pw, merchantId: mid, hubId: h }).returning();
    return { userId: u.id, role, merchantId: mid, hubId: h };
  };
  admin = await mk("admin", "a@x", null);
  courier = await mk("courier", "c@x", hubId.ALG);
  merchant = await mk("merchant", "m@x", null, m.id);
  other = await mk("merchant", "o@x", null, o.id);
});

const order = (x: Partial<NewParcel> = {}, by = merchant) =>
  createParcel(db, { merchantId: by === merchant ? merchantId : otherId, recipientName: "Karim", recipientPhone: "0770 11 22 33", destWilayaId: 16, communeId: 1601, address: "Rue", weightKg: 1, codAmount: 5000, ...x }, by);
/** Marks an order as finished, the quick way: history is all the score reads. */
const finish = (id: string, status: "delivered" | "returned", failReason: string | null = null) => db.update(parcels).set({ status, failReason, updatedAt: new Date() }).where(eq(parcels.id, id));

describe("risk score", () => {
  const none = { delivered: 0, refused: 0, unreachable: 0, declined: 0, open: 0 };
  const plain = { cod: 5000, validPhone: true, communeChosen: true };

  it("is low for a new recipient and zero for prepaid orders", () => {
    expect(scoreRisk(none, plain).score).toBe(10);
    expect(scoreRisk({ ...none, refused: 5 }, { ...plain, cod: 0 })).toEqual({ score: 0, level: "low", reasons: [] });
  });

  it("rises with refusals and falls with deliveries", () => {
    const refused = scoreRisk({ ...none, refused: 2 }, plain);
    expect(refused.score).toBeGreaterThanOrEqual(70);
    expect(refused.reasons).toEqual([{ code: "refused", n: 2 }]);
    const mixed = scoreRisk({ ...none, refused: 1, delivered: 6 }, plain);
    expect(mixed.score).toBeLessThan(refused.score);
    expect(mixed.reasons.map((r) => r.code)).toEqual(["refused", "delivered"]);
    expect(scoreRisk({ ...none, delivered: 10 }, plain).score).toBe(0);
  });

  it("counts a bad phone, a high first amount and a typed commune", () => {
    const r = scoreRisk(none, { cod: 25000, validPhone: false, communeChosen: false });
    expect(r.reasons.map((x) => x.code)).toEqual(["bad_phone", "new_high_cod", "unclear_address"]);
    expect(r.score).toBe(68);
  });
});

describe("risky orders", () => {
  it("asks a medium-risk recipient to confirm and holds a high-risk order", async () => {
    // Two earlier refusals at another shop: the reasons never name it.
    for (let i = 0; i < 2; i++) await finish((await order({}, other)).id, "returned", "refused");
    const p = await order();
    expect(p.riskScore).toBeGreaterThanOrEqual(70);
    expect(p.riskHold).toBe(true);
    expect(p.confirmation).toBe("pending");
    expect(JSON.stringify(p.riskReasons)).not.toMatch(/Other/);
    const [note] = await db.select().from(notifications).where(eq(notifications.kind, "held"));
    expect(note.body).toMatch(/\(score \d+\)/);
    expect((await heldOrders(db, merchantId)).map((h) => h.id)).toEqual([p.id]);
    expect(await heldOrders(db, otherId)).toEqual([]);

    // Not picked up while held, even once the recipient confirms.
    await db.update(parcels).set({ confirmation: "confirmed" }).where(eq(parcels.id, p.id));
    expect((await waiting(db, "pickup")).map((w) => w.id)).not.toContain(p.id);
    await expect(transition(db, { parcelId: p.id, to: "pickup_assigned", actor: admin, courierId: courier.userId })).rejects.toThrow(/on hold/);
    await expect(releaseHold(db, p.id, other)).rejects.toThrow(/Not allowed/);
    await releaseHold(db, p.id, merchant);
    expect((await waiting(db, "pickup")).map((w) => w.id)).toContain(p.id);
    await expect(releaseHold(db, p.id, merchant)).rejects.toThrow(/not on hold/);
  });

  it("follows the thresholds and can be switched off", async () => {
    await setRiskPolicy(db, { enabled: false, confirmAt: 40, holdAt: 70 });
    const p = await order();
    expect(p.riskHold).toBe(false);
    expect(p.confirmation).toBe("none");
    expect(p.riskScore).toBeGreaterThan(0); // still worked out, for the outcome table
    await setRiskPolicy(db, { enabled: true, confirmAt: 5, holdAt: 99 });
    const q = await order({ recipientPhone: "0550 99 88 77" });
    expect([q.confirmation, q.riskHold]).toEqual(["pending", false]);
    await expect(setRiskPolicy(db, { enabled: true, confirmAt: 80, holdAt: 50 })).rejects.toThrow(/at least/);
    await setRiskPolicy(db, { enabled: true, confirmAt: 40, holdAt: 70 });
    expect((await getRiskPolicy(db)).holdAt).toBe(70);
  });

  it("reports how each level turned out", async () => {
    const low = await order({ recipientPhone: "0661 00 00 01" });
    await finish(low.id, "delivered");
    const out = await riskOutcomes(db);
    expect(out.low.delivered).toBeGreaterThanOrEqual(1);
    expect(out.high.returned).toBe(0);
  });
});

describe("address reader", () => {
  const ref = async () => ({
    wilayas: await db.query.wilayas.findMany({ columns: { id: true, name: true, nameAr: true, zone: true, hubId: true } }),
    communes: await db.query.communes.findMany({ columns: { id: true, wilayaId: true, name: true, nameAr: true } }),
  });

  it("reads plainly named places without the model", async () => {
    let called = false;
    const reader: AiReader = async () => ((called = true), null);
    const a = await readAddress(db, "Cité 500 logements, Bab Ezzouar, Alger", { reader, ref: await ref() });
    expect([a.wilayaId, a.commune, a.confidence, a.source]).toEqual([16, "Bab Ezzouar", "high", "rules"]);
    expect(a.street).toMatch(/Cité 500 logements/);
    expect(called).toBe(false);
  });

  it("checks the model's reading against the directory", async () => {
    const r = await ref();
    const good: AiReader = async () => ({ wilayaId: 16, commune: "Bab Ezouar", street: "Cité 500 logts", landmark: "près de la mosquée" });
    const a = await readAddress(db, "500 logts bzouar 9rib l jam3", { reader: good, ref: r });
    expect([a.wilayaId, a.commune, a.confidence, a.source, a.landmark]).toEqual([16, "Bab Ezzouar", "medium", "ai", "près de la mosquée"]);
    // A commune that is not in the wilaya, or a wilaya that does not exist, is not taken.
    const wrong: AiReader = async () => ({ wilayaId: 16, commune: "Es Senia", street: "x", landmark: "" });
    expect((await readAddress(db, "quelque part", { reader: wrong, ref: r })).communeId).toBeNull();
    const invented: AiReader = async () => ({ wilayaId: 0, commune: "Atlantis", street: "x", landmark: "" });
    expect((await readAddress(db, "nulle part", { reader: invented, ref: r })).wilayaId).toBeNull();
    const broken: AiReader = async () => {
      throw new Error("timeout");
    };
    expect((await readAddress(db, "ailleurs", { reader: broken, ref: r })).confidence).toBe("low");
  });

  it("does not call the model when none is configured", async () => {
    const a = await readAddress(db, "quartier sans nom");
    expect([a.source, a.confidence]).toEqual(["none", "low"]);
    expect(await db.select().from(addressLookups)).toEqual([]);
  });

  it("keeps the import working without a model", async () => {
    const rows = await checkRecords(db, merchantId, [{ name: "Amina Benali", phone: "0550 12 34 56", address: "Bab Ezzouar, Alger", cod: "3000" }]);
    expect(rows[0].values?.destWilayaId, JSON.stringify(rows[0])).toBe(16);
  });
});
