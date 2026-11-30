/**
 * Card payments (CIB and Edahabia) through Chargily Pay.
 *
 * - A recipient pays for a parcel before delivery, from the tracking page. The parcel then has
 *   nothing to collect at the door, and the merchant is owed the amount as with cash.
 * - A merchant adds money to their balance, for example to clear what they owe in fees.
 *
 * Money moves in the ledger only when the provider says a checkout is paid: by its signed
 * webhook, or when we ask it after the customer comes back. Both paths are idempotent. Card money
 * sits in a clearing account until Chargily pays it out; finance records that payout, with its fee.
 *
 * Without a Chargily key, payments are off, unless PAYMENTS_DEMO=1: a demo checkout where no
 * money moves, for test sites only.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { and, desc, eq, gt, inArray, sql } from "drizzle-orm";
import type { Q } from "../db";
import type { Status } from "../domain/state";
import { merchants, parcelEvents, parcels, payments, users } from "../schema";
import { acct, balance, post } from "./ledger";
import { admins, merchantUsers, notify } from "./notify";
import { DomainError } from "./errors";
import type { Actor } from "./parcels";

export class PaymentError extends DomainError {}

export const MIN_PAYMENT = 100;
export const MAX_PAYMENT = 500_000;
const fmt = (n: number) => new Intl.NumberFormat("en-US").format(n);

// ---------- provider ----------

export type CheckoutInput = { paymentId: string; amount: number; description: string; successUrl: string; failureUrl: string; webhookUrl: string; locale: "ar" | "en" | "fr" };
export type Provider = {
  name: "chargily" | "demo";
  livemode: boolean;
  create(input: CheckoutInput): Promise<{ id: string; url: string }>;
  /** What the provider says about a checkout now. */
  status(id: string): Promise<{ status: "pending" | "paid" | "failed" | "canceled" | "expired"; amount: number }>;
};

const secret = () => process.env.CHARGILY_SECRET_KEY?.trim() ?? "";
const chargilyBase = (key: string) => (key.startsWith("live_") ? "https://pay.chargily.net/api/v2" : "https://pay.chargily.net/test/api/v2");

function chargily(key: string): Provider {
  const base = chargilyBase(key);
  const call = async (path: string, init?: RequestInit) => {
    const r = await fetch(`${base}${path}`, { ...init, headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
    const body = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    if (!r.ok) throw new PaymentError(`The card payment service refused the request (${r.status}${typeof body.message === "string" ? `: ${body.message}` : ""})`);
    return body;
  };
  return {
    name: "chargily",
    livemode: key.startsWith("live_"),
    async create(i) {
      const b = await call("/checkouts", {
        method: "POST",
        body: JSON.stringify({
          amount: i.amount,
          currency: "dzd",
          success_url: i.successUrl,
          failure_url: i.failureUrl,
          webhook_endpoint: i.webhookUrl,
          description: i.description,
          locale: i.locale,
          // The customer pays the card fee, so the merchant gets the whole amount.
          chargily_pay_fees_allocation: "customer",
          metadata: { payment_id: i.paymentId },
        }),
      });
      if (typeof b.id !== "string" || typeof b.checkout_url !== "string") throw new PaymentError("The card payment service gave an unexpected answer");
      return { id: b.id, url: b.checkout_url };
    },
    async status(id) {
      const b = await call(`/checkouts/${encodeURIComponent(id)}`);
      return { status: b.status as Awaited<ReturnType<Provider["status"]>>["status"], amount: Number(b.amount) };
    },
  };
}

/** Demo checkout: our own page, no money moves. The status lives in our table. */
function demo(q: Q): Provider {
  return {
    name: "demo",
    livemode: false,
    async create(i) {
      return { id: `demo_${i.paymentId}`, url: `/pay/demo/${i.paymentId}` };
    },
    async status(id) {
      const [p] = await q.select().from(payments).where(eq(payments.providerId, id));
      return { status: p?.status === "paid" ? "paid" : "pending", amount: p?.amount ?? 0 };
    },
  };
}

export const demoPayments = () => process.env.PAYMENTS_DEMO === "1" && !secret();

/** The configured provider, or null when card payments are off. Tests pass their own. */
export function provider(q: Q): Provider | null {
  const key = secret();
  if (key) return chargily(key);
  return demoPayments() ? demo(q) : null;
}

export const paymentsOn = () => !!secret() || demoPayments();

/** Checks a Chargily webhook: the `signature` header is the HMAC-SHA256 of the raw body with the secret key. */
export function verifyChargily(raw: string, signature: string | null, key = secret()) {
  if (!key || !signature) return false;
  const want = Buffer.from(createHmac("sha256", key).update(raw).digest("hex"));
  const got = Buffer.from(signature.trim());
  return want.length === got.length && timingSafeEqual(want, got);
}

// ---------- starting a payment ----------

/** Statuses in which a recipient can still pay instead of handing over cash. */
const PAYABLE: Status[] = ["created", "pickup_assigned", "picked_up", "at_origin_hub", "in_transit", "at_destination_hub", "out_for_delivery", "attempt_failed", "ready_for_pickup"];

export function canPrepay(p: { codAmount: number; status: string; kind: string; prepaidAmount: number }) {
  return p.kind === "delivery" && p.prepaidAmount === 0 && p.codAmount >= MIN_PAYMENT && p.codAmount <= MAX_PAYMENT && PAYABLE.includes(p.status as Status);
}

type Urls = { base: string; locale: "ar" | "en" | "fr" };

async function open(q: Q, pv: Provider, row: Omit<typeof payments.$inferInsert, "provider">, urls: Urls & { success: string; failure: string; description: string }) {
  const [pay] = await q.insert(payments).values({ ...row, provider: pv.name, livemode: pv.livemode }).returning();
  try {
    const c = await pv.create({ paymentId: pay.id, amount: pay.amount, description: urls.description, successUrl: urls.success, failureUrl: urls.failure, webhookUrl: `${urls.base}/api/payments/chargily`, locale: urls.locale });
    const url = c.url.startsWith("/") ? `${urls.base}${c.url}` : c.url;
    await q.update(payments).set({ providerId: c.id, checkoutUrl: url }).where(eq(payments.id, pay.id));
    return { id: pay.id, url };
  } catch (e) {
    await q.update(payments).set({ status: "failed", note: e instanceof Error ? e.message.slice(0, 200) : "error" }).where(eq(payments.id, pay.id));
    throw e;
  }
}

/** A recipient starts paying for their parcel. Reuses a checkout opened in the last 30 minutes. */
export async function startParcelPayment(q: Q, parcelId: string, urls: Urls, pv = provider(q)) {
  if (!pv) throw new PaymentError("Card payment is not available yet");
  const [p] = await q.select().from(parcels).where(eq(parcels.id, parcelId));
  if (!p) throw new DomainError("Parcel not found");
  if (!canPrepay(p)) throw new PaymentError("This parcel can no longer be paid by card");
  const [recent] = await q
    .select()
    .from(payments)
    .where(and(eq(payments.parcelId, p.id), eq(payments.status, "pending"), eq(payments.amount, p.codAmount), gt(payments.createdAt, new Date(Date.now() - 30 * 60_000))))
    .orderBy(desc(payments.createdAt))
    .limit(1);
  if (recent?.checkoutUrl) return { id: recent.id, url: recent.checkoutUrl };
  const back = `${urls.base}/track/${p.tracking}`;
  return open(q, pv, { kind: "parcel", merchantId: p.merchantId, parcelId: p.id, amount: p.codAmount }, { ...urls, success: `${back}?payment=done`, failure: `${back}?payment=failed`, description: `Masar ${p.tracking}` });
}

/** A merchant adds money to their balance. */
export async function startWalletPayment(q: Q, merchantId: string, amount: number, actor: Actor, urls: Urls, pv = provider(q)) {
  if (!pv) throw new PaymentError("Card payment is not available yet");
  if (actor.role !== "merchant" || actor.merchantId !== merchantId) throw new DomainError("Not allowed");
  if (!Number.isInteger(amount) || amount < MIN_PAYMENT || amount > MAX_PAYMENT) throw new PaymentError(`Pay between ${fmt(MIN_PAYMENT)} and ${fmt(MAX_PAYMENT)} DZD`);
  const back = `${urls.base}/merchant/wallet`;
  return open(q, pv, { kind: "wallet", merchantId, amount, createdBy: actor.userId }, { ...urls, success: `${back}?payment=done`, failure: `${back}?payment=failed`, description: "Masar balance" });
}

// ---------- the provider's answer ----------

/**
 * Books a paid checkout, once. A parcel payment takes the place of cash at the door: the parcel
 * has nothing left to collect, is confirmed and no longer held for risk. If the parcel was
 * already delivered or sent back by then, the money is owed back to the recipient.
 */
export async function markPaid(db: Q, providerId: string, amount: number) {
  return db.transaction(async (tx) => {
    const [pay] = await tx.select().from(payments).where(eq(payments.providerId, providerId)).for("update");
    if (!pay) throw new PaymentError("Unknown payment");
    if (pay.status !== "pending" && pay.status !== "failed" && pay.status !== "canceled") return pay;
    if (amount !== pay.amount) throw new PaymentError(`Paid amount ${amount} does not match ${pay.amount}`);
    const now = new Date();
    let status: "paid" | "refund_due" = "paid";
    await post(tx, {
      kind: "card_payment",
      parcelId: pay.parcelId ?? undefined,
      memo: pay.kind === "parcel" ? "Paid by card before delivery" : "Balance added by card",
      lines: [
        { account: acct.cardClearing, amount: pay.amount },
        { account: acct.merchant(pay.merchantId), amount: -pay.amount },
      ],
    });
    if (pay.parcelId) {
      const [p] = await tx.select().from(parcels).where(eq(parcels.id, pay.parcelId)).for("update");
      if (p && canPrepay(p) && p.codAmount === pay.amount) {
        await tx
          .update(parcels)
          .set({ prepaidAmount: pay.amount, codAmount: 0, allowPartial: false, riskHold: false, ...(p.confirmation === "pending" ? { confirmation: "confirmed" as const, confirmedAt: now } : {}), updatedAt: now })
          .where(eq(parcels.id, p.id));
        await tx.insert(parcelEvents).values({ parcelId: p.id, status: p.status, note: `Paid by card: ${fmt(pay.amount)} DZD`, createdAt: now });
        await notify(tx, await merchantUsers(tx, p.merchantId), "paid_online", { name: p.recipientName, amount: fmt(pay.amount), tracking: p.tracking }, { parcelId: p.id }, `${pay.id}:paid`);
      } else {
        // Paid too late (already delivered, cancelled, or paid twice): the recipient gets it back.
        status = "refund_due";
        if (p) await notify(tx, await admins(tx), "refund_due", { tracking: p.tracking, amount: fmt(pay.amount) }, { parcelId: p.id }, `${pay.id}:refund`);
      }
    }
    const [out] = await tx.update(payments).set({ status, paidAt: now }).where(eq(payments.id, pay.id)).returning();
    return out;
  });
}

export async function markUnpaid(q: Q, providerId: string, status: "failed" | "canceled") {
  await q.update(payments).set({ status }).where(and(eq(payments.providerId, providerId), eq(payments.status, "pending")));
}

/** Asks the provider about a pending payment (when the customer comes back) and books it if paid. */
export async function syncPayment(db: Q, paymentId: string, pv = provider(db)) {
  const [pay] = await db.select().from(payments).where(eq(payments.id, paymentId));
  if (!pay || pay.status !== "pending" || !pay.providerId || !pv || pv.name !== pay.provider) return pay ?? null;
  const s = await pv.status(pay.providerId);
  if (s.status === "paid") return markPaid(db, pay.providerId, s.amount);
  if (s.status === "failed" || s.status === "canceled" || s.status === "expired") await markUnpaid(db, pay.providerId, s.status === "expired" ? "canceled" : s.status);
  return (await db.select().from(payments).where(eq(payments.id, paymentId)))[0];
}

/** The latest payment for a parcel, synced with the provider if it is still pending. */
export async function latestParcelPayment(db: Q, parcelId: string) {
  const [pay] = await db.select().from(payments).where(eq(payments.parcelId, parcelId)).orderBy(desc(payments.createdAt)).limit(1);
  if (!pay) return null;
  if (pay.status !== "pending") return pay;
  try {
    return await syncPayment(db, pay.id);
  } catch {
    return pay;
  }
}

// ---------- refunds and payouts from the provider ----------

/** A prepaid parcel that did not reach the recipient: the card payment is owed back. */
export async function flagRefund(q: Q, parcelId: string) {
  const out = await q.update(payments).set({ status: "refund_due" }).where(and(eq(payments.parcelId, parcelId), eq(payments.status, "paid"))).returning();
  for (const pay of out) {
    const [p] = await q.select({ tracking: parcels.tracking }).from(parcels).where(eq(parcels.id, parcelId));
    await notify(q, await admins(q), "refund_due", { tracking: p?.tracking ?? "", amount: fmt(pay.amount) }, { parcelId }, `${pay.id}:refund`);
  }
  return out.length;
}

/** Operations refunded the recipient (from the Chargily dashboard or by transfer): the merchant gives the amount back. */
export async function markRefunded(db: Q, paymentId: string, actor: Actor, note = "") {
  if (actor.role !== "admin") throw new DomainError("Only operations can record refunds");
  return db.transaction(async (tx) => {
    const [pay] = await tx.select().from(payments).where(eq(payments.id, paymentId)).for("update");
    if (!pay) throw new PaymentError("Unknown payment");
    if (pay.status !== "refund_due") throw new PaymentError("This payment is not waiting for a refund");
    await post(tx, {
      kind: "card_refund",
      parcelId: pay.parcelId ?? undefined,
      memo: `Card refund${note ? `: ${note}` : ""}`,
      createdBy: actor.userId,
      lines: [
        { account: acct.merchant(pay.merchantId), amount: pay.amount },
        { account: acct.cardClearing, amount: -pay.amount },
      ],
    });
    const [out] = await tx.update(payments).set({ status: "refunded", refundedAt: new Date(), note: note.slice(0, 200) }).where(eq(payments.id, pay.id)).returning();
    return out;
  });
}

/** Chargily paid card money out to the company's bank account, minus its fee. */
export async function recordSettlement(db: Q, v: { received: number; fee: number; reference: string }, actor: Actor) {
  if (actor.role !== "admin") throw new DomainError("Only operations can record payouts");
  if (!Number.isInteger(v.received) || v.received <= 0 || !Number.isInteger(v.fee) || v.fee < 0) throw new PaymentError("Amounts are whole dinars; the amount received must be more than 0");
  if (!v.reference.trim()) throw new PaymentError("Give the bank reference of the payout");
  return db.transaction(async (tx) => {
    const waiting = await balance(tx, acct.cardClearing);
    if (v.received + v.fee > waiting) throw new PaymentError(`Only ${fmt(waiting)} DZD of card payments are waiting to be paid out`);
    return post(tx, {
      kind: "card_settlement",
      memo: `Card payout ${v.reference.trim().slice(0, 60)}`,
      createdBy: actor.userId,
      lines: [
        { account: acct.companyBank, amount: v.received },
        { account: acct.expenseCardFees, amount: v.fee },
        { account: acct.cardClearing, amount: -(v.received + v.fee) },
      ],
    });
  });
}

// ---------- lists ----------

export function listPayments(q: Q, f: { merchantId?: string; status?: (typeof payments.$inferSelect)["status"][]; limit?: number } = {}) {
  return q
    .select({ p: payments, tracking: parcels.tracking, merchant: merchants.name, by: users.name })
    .from(payments)
    .innerJoin(merchants, eq(payments.merchantId, merchants.id))
    .leftJoin(parcels, eq(payments.parcelId, parcels.id))
    .leftJoin(users, eq(payments.createdBy, users.id))
    .where(and(f.merchantId ? eq(payments.merchantId, f.merchantId) : undefined, f.status ? inArray(payments.status, f.status) : undefined))
    .orderBy(desc(payments.createdAt))
    .limit(f.limit ?? 100);
}

export async function cardTotals(q: Q) {
  const [r] = await q
    .select({
      paid30: sql<number>`coalesce(sum(${payments.amount}) filter (where ${payments.status} in ('paid', 'refund_due', 'refunded') and ${payments.paidAt} > now() - interval '30 days'), 0)::int`,
      refundDue: sql<number>`coalesce(sum(${payments.amount}) filter (where ${payments.status} = 'refund_due'), 0)::int`,
    })
    .from(payments);
  return { ...r, clearing: await balance(q, acct.cardClearing) };
}
