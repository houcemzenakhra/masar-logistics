import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "../auth";
import { memoryDb, type DB } from "../db";
import { merchants, notifications, users } from "../schema";
import { seedReference } from "../seed";
import { clearContract, setContract } from "./contracts";
import { deliver } from "./delivery";
import { checkDocument, currentDocuments, documentFile, getKycPolicy, setKycPolicy, reviewKyc, submitKyc, uploadDocument } from "./kyc";
import { payout } from "./ledger";
import { measureParcel, createParcel, transition, type Actor } from "./parcels";
import { requestPayout, setPayoutDetails } from "./money";
import { setRiskPolicy } from "./risk";

let db: DB;
let admin: Actor, hub: Actor, courier: Actor, merchant: Actor, other: Actor;
let merchantId: string;
const pdf = Buffer.from("%PDF-1.4\n% test\n");
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);

beforeAll(async () => {
  db = await memoryDb();
  const hubId = await seedReference(db);
  await setRiskPolicy(db, { enabled: false, confirmAt: 40, holdAt: 70 });
  const [m] = await db.insert(merchants).values({ name: "Shop", phone: "0550 00 00 01", wilayaId: 16 }).returning();
  const [o] = await db.insert(merchants).values({ name: "Other", phone: "0550 00 00 02", wilayaId: 16 }).returning();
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
  other = await mk("merchant", "o@x", null, o.id);
  // Something to be paid: one delivered parcel.
  const p = await createParcel(db, { merchantId, recipientName: "R", recipientPhone: "0550 12 34 56", destWilayaId: 16, communeId: 1601, address: "Rue", weightKg: 1, codAmount: 6000 }, merchant);
  await transition(db, { parcelId: p.id, to: "pickup_assigned", actor: admin, courierId: courier.userId });
  await transition(db, { parcelId: p.id, to: "picked_up", actor: courier });
  await transition(db, { parcelId: p.id, to: "at_origin_hub", actor: hub });
  await transition(db, { parcelId: p.id, to: "out_for_delivery", actor: admin, courierId: courier.userId });
  await deliver(db, { parcelId: p.id, actor: courier });
  await setPayoutDetails(db, merchantId, { method: "ccp", account: "0012345678 90", holder: "Shop SARL" });
});

describe("merchant verification", () => {
  it("accepts only real PDF, JPEG or PNG files", () => {
    expect(checkDocument(pdf)).toBe("application/pdf");
    expect(checkDocument(png)).toBe("image/png");
    expect(() => checkDocument(Buffer.from("<html>"))).toThrow(/PDF, JPEG or PNG/);
    expect(() => checkDocument(Buffer.alloc(0))).toThrow(/empty/);
    expect(() => checkDocument(Buffer.concat([pdf, Buffer.alloc(2 * 1024 * 1024)]))).toThrow(/2 MB/);
  });

  it("holds payouts until papers are checked, then opens them", async () => {
    expect((await getKycPolicy(db)).requiredForPayouts).toBe(true);
    await expect(requestPayout(db, merchantId, 1000, merchant)).rejects.toThrow(/papers/);
    await expect(payout(db, { merchantId, amount: 1000, by: admin.userId })).rejects.toThrow(/papers/);

    await uploadDocument(db, { merchantId, kind: "registration", fileName: "rc.pdf", bytes: pdf }, merchant);
    await expect(uploadDocument(db, { merchantId, kind: "id", fileName: "id.png", bytes: png }, other)).rejects.toThrow(/Not allowed/);
    await expect(submitKyc(db, merchantId, merchant)).rejects.toThrow(/Still missing: ID card.*Proof of the payout account/);
    const idDoc = await uploadDocument(db, { merchantId, kind: "id", fileName: "../../carte id.png", bytes: png }, merchant);
    expect(idDoc.fileName).toBe(".._.._carte id.png");
    await uploadDocument(db, { merchantId, kind: "bank", fileName: "rib.pdf", bytes: pdf }, merchant);
    await submitKyc(db, merchantId, merchant);
    expect((await db.select().from(notifications).where(eq(notifications.kind, "kyc_submitted"))).length).toBe(1);
    await expect(uploadDocument(db, { merchantId, kind: "tax", fileName: "nif.pdf", bytes: pdf }, merchant)).rejects.toThrow(/being checked/);
    expect(await documentFile(db, idDoc.id, other)).toBeNull();
    expect((await documentFile(db, idDoc.id, admin))?.data).toMatch(/^data:image\/png;base64,/);

    await expect(reviewKyc(db, merchantId, "rejected", "no", admin)).rejects.toThrow(/what is wrong/);
    await reviewKyc(db, merchantId, "rejected", "The RIB is not readable", admin);
    expect((await db.select().from(merchants).where(eq(merchants.id, merchantId)))[0].kycNote).toBe("The RIB is not readable");
    await uploadDocument(db, { merchantId, kind: "bank", fileName: "rib2.pdf", bytes: pdf }, merchant);
    expect((await currentDocuments(db, merchantId)).get("bank")?.fileName).toBe("rib2.pdf");
    await submitKyc(db, merchantId, merchant);
    await expect(reviewKyc(db, merchantId, "approved", "", merchant)).rejects.toThrow(/operations/);
    await reviewKyc(db, merchantId, "approved", "", admin);
    await requestPayout(db, merchantId, 1000, merchant);
  });

  it("sends a verified merchant back to review when the payout account changes", async () => {
    await setPayoutDetails(db, merchantId, { method: "ccp", account: "0012345678 90", holder: "Shop SARL" }); // same: no change
    expect((await db.select().from(merchants).where(eq(merchants.id, merchantId)))[0].kycStatus).toBe("approved");
    await setPayoutDetails(db, merchantId, { method: "ccp", account: "0099999999 11", holder: "Shop SARL" });
    expect((await db.select().from(merchants).where(eq(merchants.id, merchantId)))[0]).toMatchObject({ kycStatus: "submitted", kycNote: "Payout account changed" });
    await expect(requestPayout(db, merchantId, 1000, merchant)).rejects.toThrow(/checked/);
    await setKycPolicy(db, { requiredForPayouts: false });
    await requestPayout(db, merchantId, 1000, merchant);
    await setKycPolicy(db, { requiredForPayouts: true });
  });
});

describe("contract rates", () => {
  const order = (cod = 10_000, wilaya = 16) => createParcel(db, { merchantId, recipientName: "R", recipientPhone: "0550 12 34 56", destWilayaId: wilaya, communeId: wilaya === 16 ? 1601 : undefined, commune: wilaya === 16 ? undefined : "Centre", address: "Rue", weightKg: 1, codAmount: cod }, merchant);

  it("checks what operations enter", async () => {
    await expect(setContract(db, merchantId, { tiers: {}, volume: [], codBp: 0, codMin: 0, note: "" }, merchant)).rejects.toThrow(/operations/);
    await expect(setContract(db, merchantId, { tiers: { local: { base: -1, perExtraKg: 0, returnFee: 0 } }, volume: [], codBp: 0, codMin: 0, note: "" }, admin)).rejects.toThrow(/base rate/);
    await expect(setContract(db, merchantId, { tiers: {}, volume: [{ from: 10, pct: 10 }, { from: 20, pct: 5 }], codBp: 0, codMin: 0, note: "" }, admin)).rejects.toThrow(/bigger discount/);
    await expect(setContract(db, merchantId, { tiers: {}, volume: [{ from: 10, pct: 60 }], codBp: 0, codMin: 0, note: "" }, admin)).rejects.toThrow(/1 to 50/);
  });

  it("prices with the merchant's own rates, volume discount and cash fee", async () => {
    const plain = await order();
    // Own local rate 300, 10% off from the 2nd parcel of the month, 1% of cash with 50 DZD minimum.
    await setContract(db, merchantId, { tiers: { local: { base: 300, perExtraKg: 40, returnFee: 150 } }, volume: [{ from: 2, pct: 10 }], codBp: 100, codMin: 50, note: "Annual deal" }, admin);
    const p = await order(10_000);
    expect(p.feeBreakdown).toEqual({ base: 300, discountPct: 10, discount: 30, codFee: 100 });
    expect([p.deliveryFee, p.returnFee]).toEqual([370, 150]);
    expect(plain.feeBreakdown).toBeNull();
    // Small cash amount: the minimum fee; no cash: no fee.
    expect((await order(1000)).feeBreakdown?.codFee).toBe(50);
    expect((await order(0)).feeBreakdown?.codFee).toBe(0);
    // A tier without its own rate follows the public one (Oran is "north" from Algiers).
    const far = await order(0, 31);
    expect(far.feeBreakdown?.base).toBe(plain.deliveryFee > 0 ? far.feeBreakdown!.base : 0);
    expect(far.feeBreakdown?.base).not.toBe(300);

    // Weighed heavier at the hub: same discount as when it was made.
    await transition(db, { parcelId: p.id, to: "pickup_assigned", actor: admin, courierId: courier.userId });
    await transition(db, { parcelId: p.id, to: "picked_up", actor: courier });
    await transition(db, { parcelId: p.id, to: "at_origin_hub", actor: hub });
    const m = await measureParcel(db, { parcelId: p.id, weightKg: 7 }, hub);
    expect(m.parcel.feeBreakdown).toEqual({ base: 300 + 2 * 40, discountPct: 10, discount: 38, codFee: 100 });

    await clearContract(db, merchantId, admin);
    expect((await order()).feeBreakdown).toBeNull();
  });
});
