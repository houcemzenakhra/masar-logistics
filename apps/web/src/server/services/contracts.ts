/**
 * Contract rates: a merchant's own prices, agreed with sales. Rates per tier override the public
 * ones (a tier left out follows them), a discount on the delivery fee once the merchant has sent
 * a number of parcels in the month, and a fee on the cash collected for them.
 */
import { and, eq, gte, sql } from "drizzle-orm";
import type { Q } from "../db";
import type { Tier, TierKey } from "../domain/pricing";
import { merchantContracts, parcels } from "../schema";
import { DomainError } from "./errors";
import type { Actor } from "./parcels";

export type Contract = typeof merchantContracts.$inferSelect;
export type ContractInput = Pick<Contract, "tiers" | "volume" | "codBp" | "codMin" | "note">;
const KEYS: TierKey[] = ["local", "north", "highlands", "south"];

export const getContract = (q: Q, merchantId: string) => q.select().from(merchantContracts).where(eq(merchantContracts.merchantId, merchantId)).then((r) => r[0] ?? null);

export async function setContract(q: Q, merchantId: string, v: ContractInput, actor: Actor) {
  if (actor.role !== "admin") throw new DomainError("Only operations set contract rates");
  const whole = (n: number, what: string, max = 1_000_000) => {
    if (!Number.isInteger(n) || n < 0 || n > max) throw new DomainError(`${what} must be a whole number from 0 to ${max}`);
  };
  for (const [k, t] of Object.entries(v.tiers)) {
    if (!KEYS.includes(k as TierKey) || !t) throw new DomainError("Unknown rate tier");
    whole(t.base, "A base rate");
    whole(t.perExtraKg, "A rate per extra kg");
    whole(t.returnFee, "A return fee");
  }
  const steps = [...v.volume].sort((a, b) => a.from - b.from);
  if (steps.length > 4) throw new DomainError("At most 4 volume steps");
  for (const [i, s] of steps.entries()) {
    whole(s.from, "A volume step", 1_000_000);
    if (s.from < 1) throw new DomainError("A volume step starts at 1 parcel or more");
    if (!(s.pct > 0 && s.pct <= 50) || !Number.isInteger(s.pct)) throw new DomainError("A volume discount is a whole percentage from 1 to 50");
    if (i > 0 && (s.from === steps[i - 1].from || s.pct <= steps[i - 1].pct)) throw new DomainError("Each volume step needs more parcels and a bigger discount than the one before");
  }
  whole(v.codBp, "The fee on cash collected", 1000);
  whole(v.codMin, "The minimum fee on cash collected", 10_000);
  const row = { tiers: v.tiers, volume: steps, codBp: v.codBp, codMin: v.codMin, note: v.note.trim().slice(0, 300), updatedBy: actor.userId, updatedAt: new Date() };
  await q.insert(merchantContracts).values({ merchantId, ...row }).onConflictDoUpdate({ target: merchantContracts.merchantId, set: row });
}

export async function clearContract(q: Q, merchantId: string, actor: Actor) {
  if (actor.role !== "admin") throw new DomainError("Only operations set contract rates");
  await q.delete(merchantContracts).where(eq(merchantContracts.merchantId, merchantId));
}

/** The tier to price with: the merchant's own when the contract has one. */
export function contractTier(tier: Tier, c: Contract | null): Tier {
  const own = c?.tiers[tier.key];
  return own ? { ...tier, ...own } : tier;
}

/** Discount for the merchant's volume this month (parcels already sent, before this one). */
export function volumePct(c: Contract | null, sentThisMonth: number) {
  let pct = 0;
  for (const s of c?.volume ?? []) if (sentThisMonth + 1 >= s.from) pct = s.pct;
  return pct;
}

export const codFee = (c: Contract | null, cod: number) => (c && c.codBp > 0 && cod > 0 ? Math.max(c.codMin, Math.round((cod * c.codBp) / 10_000)) : 0);

/** Delivery parcels the merchant made since the 1st of the month, Algeria time. */
export async function sentThisMonth(q: Q, merchantId: string) {
  const now = new Date();
  const local = new Date(now.getTime() + 3600_000);
  const from = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1, -1));
  const [r] = await q.select({ n: sql<number>`count(*)::int` }).from(parcels).where(and(eq(parcels.merchantId, merchantId), eq(parcels.kind, "delivery"), gte(parcels.createdAt, from)));
  return r.n;
}
