/**
 * Cash-on-delivery risk: how likely a new order is to come back unpaid, from what happened to the
 * recipient's earlier orders (with any merchant) and from the order itself. A medium risk asks the
 * recipient to confirm first; a high risk also holds the order until the merchant or operations
 * sends it anyway. The reasons never name other merchants.
 */
import { and, desc, eq, gte, inArray, ne, sql } from "drizzle-orm";
import type { Q } from "../db";
import { parcelEvents, parcels, settings } from "../schema";
import { merchantUsers, notify } from "./notify";
import { DomainError, type Actor } from "./parcels";

export type RiskPolicy = { enabled: boolean; confirmAt: number; holdAt: number };
const DEFAULTS: RiskPolicy = { enabled: true, confirmAt: 40, holdAt: 70 };
const DAYS = 365;

export async function getRiskPolicy(q: Q): Promise<RiskPolicy> {
  const [r] = await q.select().from(settings).where(eq(settings.key, "riskPolicy"));
  return { ...DEFAULTS, ...((r?.value ?? {}) as Partial<RiskPolicy>) };
}

export async function setRiskPolicy(q: Q, v: RiskPolicy) {
  for (const n of [v.confirmAt, v.holdAt]) if (!Number.isInteger(n) || n < 1 || n > 100) throw new DomainError("Thresholds are whole numbers from 1 to 100");
  if (v.holdAt < v.confirmAt) throw new DomainError("The hold threshold must be at least the confirmation threshold");
  await q.insert(settings).values({ key: "riskPolicy", value: v }).onConflictDoUpdate({ target: settings.key, set: { value: v, updatedAt: new Date() } });
}

export type RiskCode = "refused" | "unreachable" | "declined" | "delivered" | "open_orders" | "bad_phone" | "high_cod" | "new_high_cod" | "unclear_address";
export type RiskReason = { code: RiskCode; n?: number };
export type Risk = { score: number; level: "low" | "medium" | "high"; reasons: RiskReason[] };

/** English sentences for each reason; `{n}` is the count. Translated like the rest of the interface. */
export const RISK_TEXT: Record<RiskCode, string> = {
  refused: "Earlier orders refused: {n}",
  unreachable: "Earlier orders where nobody answered: {n}",
  declined: "Order confirmations declined: {n}",
  delivered: "Earlier orders delivered: {n}",
  open_orders: "Other orders on the way to this phone: {n}",
  bad_phone: "Not a valid Algerian mobile number",
  high_cod: "High amount to collect",
  new_high_cod: "First order, and a high amount",
  unclear_address: "Commune typed by hand, not chosen from the list",
};

export type RiskHistory = { delivered: number; refused: number; unreachable: number; declined: number; open: number };
export type RiskInput = { cod: number; validPhone: boolean; communeChosen: boolean };

export const HIGH_COD = 20_000;

/** The score itself, without the database, so it can be tested and explained. */
export function scoreRisk(h: RiskHistory, o: RiskInput): Risk {
  if (o.cod <= 0) return { score: 0, level: "low", reasons: [] };
  const reasons: RiskReason[] = [];
  let s = 10;
  const settled = h.delivered + h.refused + h.unreachable;
  if (h.refused) {
    s += Math.min(45, h.refused * 20) + Math.round((h.refused / settled) * 25);
    reasons.push({ code: "refused", n: h.refused });
  }
  if (h.unreachable) {
    s += Math.min(24, h.unreachable * 8);
    reasons.push({ code: "unreachable", n: h.unreachable });
  }
  if (h.declined) {
    s += Math.min(30, h.declined * 15);
    reasons.push({ code: "declined", n: h.declined });
  }
  if (h.open) {
    s += Math.min(20, h.open * 10);
    reasons.push({ code: "open_orders", n: h.open });
  }
  if (!o.validPhone) {
    s += 30;
    reasons.push({ code: "bad_phone" });
  }
  if (o.cod >= HIGH_COD) {
    if (settled === 0) {
      s += 20;
      reasons.push({ code: "new_high_cod" });
    } else {
      s += 8;
      reasons.push({ code: "high_cod" });
    }
  }
  if (!o.communeChosen) {
    s += 8;
    reasons.push({ code: "unclear_address" });
  }
  if (h.delivered) {
    s -= Math.min(30, h.delivered * 6);
    reasons.push({ code: "delivered", n: h.delivered });
  }
  const score = Math.max(0, Math.min(100, s));
  return { score, level: levelOf(score, DEFAULTS), reasons };
}

export const levelOf = (score: number | null, p: RiskPolicy): Risk["level"] => (score == null || score < p.confirmAt ? "low" : score < p.holdAt ? "medium" : "high");

/** What happened to earlier orders to this phone, with any merchant. */
export async function riskHistory(q: Q, phone: string, excludeId?: string): Promise<RiskHistory> {
  const since = new Date(Date.now() - DAYS * 86400_000);
  const open = ["created", "pickup_assigned", "picked_up", "at_origin_hub", "in_transit", "at_destination_hub", "out_for_delivery", "attempt_failed", "ready_for_pickup"];
  const [r] = await q
    .select({
      delivered: sql<number>`count(*) filter (where ${parcels.status} = 'delivered')::int`,
      refused: sql<number>`count(*) filter (where ${parcels.status} in ('returned', 'return_initiated') and ${parcels.failReason} = 'refused')::int`,
      unreachable: sql<number>`count(*) filter (where ${parcels.status} in ('returned', 'return_initiated') and coalesce(${parcels.failReason}, '') <> 'refused')::int`,
      declined: sql<number>`count(*) filter (where ${parcels.confirmation} = 'declined')::int`,
      open: sql<number>`count(*) filter (where ${parcels.status} in (${sql.join(open.map((x) => sql`${x}`), sql`, `)}) and ${parcels.createdAt} > now() - interval '3 days')::int`,
    })
    .from(parcels)
    .where(and(eq(parcels.recipientPhone, phone), eq(parcels.kind, "delivery"), gte(parcels.createdAt, since), excludeId ? ne(parcels.id, excludeId) : undefined));
  return r;
}

/** Scores a new order, with the policy's level. */
export async function assessOrder(q: Q, o: RiskInput & { phone: string }): Promise<Risk & { policy: RiskPolicy }> {
  const policy = await getRiskPolicy(q);
  const r = scoreRisk(await riskHistory(q, o.phone), o);
  return { ...r, level: policy.enabled ? levelOf(r.score, policy) : "low", policy };
}

/** Tells the merchant's people an order is held. Called by createParcel. */
export async function announceHold(q: Q, p: { id: string; tracking: string; recipientName: string; merchantId: string; riskScore: number | null }) {
  await notify(q, await merchantUsers(q, p.merchantId), "held", { tracking: p.tracking, name: p.recipientName, score: String(p.riskScore ?? "") }, { parcelId: p.id }, `${p.id}:held`);
}

/** The merchant (taking the risk) or operations sends a held order anyway. */
export async function releaseHold(db: Q, parcelId: string, actor: Actor) {
  return db.transaction(async (tx) => {
    const [p] = await tx.select().from(parcels).where(eq(parcels.id, parcelId)).for("update");
    if (!p) throw new DomainError("Parcel not found");
    if (actor.role === "merchant" ? actor.merchantId !== p.merchantId : actor.role !== "admin") throw new DomainError("Not allowed");
    if (!p.riskHold) throw new DomainError("This order is not on hold");
    const now = new Date();
    await tx.update(parcels).set({ riskHold: false, updatedAt: now }).where(eq(parcels.id, p.id));
    await tx.insert(parcelEvents).values({ parcelId: p.id, status: p.status, actorId: actor.userId, note: "Sent despite the risk", createdAt: now });
    return true;
  });
}

/** Orders on hold, for operations (all) or one merchant. */
export function heldOrders(q: Q, merchantId?: string) {
  return q
    .select({ id: parcels.id, tracking: parcels.tracking, recipientName: parcels.recipientName, recipientPhone: parcels.recipientPhone, codAmount: parcels.codAmount, riskScore: parcels.riskScore, riskReasons: parcels.riskReasons, merchantId: parcels.merchantId, createdAt: parcels.createdAt, confirmation: parcels.confirmation })
    .from(parcels)
    .where(and(eq(parcels.riskHold, true), eq(parcels.status, "created"), merchantId ? eq(parcels.merchantId, merchantId) : undefined))
    .orderBy(desc(parcels.createdAt))
    .limit(200);
}

/**
 * Does the score work? For orders that finished in the last 90 days: how many of each level were
 * delivered and how many came back. If high-risk orders do not come back more often, the
 * thresholds need changing.
 */
export async function riskOutcomes(q: Q) {
  const p = await getRiskPolicy(q);
  const rows = await q
    .select({ score: parcels.riskScore, status: parcels.status, n: sql<number>`count(*)::int` })
    .from(parcels)
    .where(and(inArray(parcels.status, ["delivered", "returned"]), gte(parcels.updatedAt, new Date(Date.now() - 90 * 86400_000)), sql`${parcels.riskScore} is not null`))
    .groupBy(parcels.riskScore, parcels.status);
  const out = { low: { delivered: 0, returned: 0 }, medium: { delivered: 0, returned: 0 }, high: { delivered: 0, returned: 0 } };
  for (const r of rows) out[levelOf(r.score, p)][r.status as "delivered" | "returned"] += r.n;
  return out;
}
