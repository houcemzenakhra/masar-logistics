/**
 * Merchant verification (KYC). Before Masar pays money out to a merchant, operations check who
 * they are: business registration (RC or auto-entrepreneur card), the manager's ID, and proof
 * of the payout account (RIB or CCP). The tax card (NIF) is optional.
 *
 * Changing the payout account of a verified merchant sends it back to review: a stolen password
 * should not be enough to redirect someone's money.
 */
import { and, desc, eq, inArray } from "drizzle-orm";
import type { Q } from "../db";
import { merchantDocuments, merchants, settings } from "../schema";
import { DomainError } from "./errors";
import { admins, merchantUsers, notify } from "./notify";
import type { Actor } from "./parcels";

export type DocKind = (typeof merchantDocuments.$inferSelect)["kind"];
export const DOC_KINDS: DocKind[] = ["registration", "id", "bank", "tax"];
export const REQUIRED_DOCS: DocKind[] = ["registration", "id", "bank"];
export const DOC_LABEL: Record<DocKind, string> = {
  registration: "Business registration (RC or auto-entrepreneur card)",
  id: "ID card or passport of the manager",
  bank: "Proof of the payout account (RIB or CCP)",
  tax: "Tax card (NIF)",
};
export const MAX_DOC_BYTES = 2 * 1024 * 1024;

export type KycPolicy = { requiredForPayouts: boolean };
const DEFAULTS: KycPolicy = { requiredForPayouts: true };

export async function getKycPolicy(q: Q): Promise<KycPolicy> {
  const [r] = await q.select().from(settings).where(eq(settings.key, "kyc"));
  return { ...DEFAULTS, ...((r?.value ?? {}) as Partial<KycPolicy>) };
}
export async function setKycPolicy(q: Q, v: KycPolicy) {
  await q.insert(settings).values({ key: "kyc", value: v }).onConflictDoUpdate({ target: settings.key, set: { value: v, updatedAt: new Date() } });
}

const TYPES: [string, (b: Buffer) => boolean][] = [
  ["application/pdf", (b) => b.subarray(0, 5).toString("latin1") === "%PDF-"],
  ["image/jpeg", (b) => b[0] === 0xff && b[1] === 0xd8],
  ["image/png", (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47],
];

/** The bytes must really be a PDF, JPEG or PNG, whatever the file name says. */
export function checkDocument(bytes: Buffer) {
  if (bytes.length === 0) throw new DomainError("The file is empty");
  if (bytes.length > MAX_DOC_BYTES) throw new DomainError("The file is too large: keep it under 2 MB");
  const t = TYPES.find(([, test]) => test(bytes));
  if (!t) throw new DomainError("Send a PDF, JPEG or PNG file");
  return t[0];
}

const canSee = (actor: Actor, merchantId: string) => actor.role === "admin" || (actor.role === "merchant" && actor.merchantId === merchantId);

export async function uploadDocument(q: Q, a: { merchantId: string; kind: DocKind; fileName: string; bytes: Buffer }, actor: Actor) {
  if (!canSee(actor, a.merchantId)) throw new DomainError("Not allowed");
  if (!DOC_KINDS.includes(a.kind)) throw new DomainError("Unknown document type");
  const mime = checkDocument(a.bytes);
  const [m] = await q.select({ status: merchants.kycStatus }).from(merchants).where(eq(merchants.id, a.merchantId));
  if (!m) throw new DomainError("Merchant not found");
  if (m.status === "submitted" && actor.role === "merchant") throw new DomainError("Your papers are being checked. Wait for the answer before sending new ones.");
  const [doc] = await q
    .insert(merchantDocuments)
    .values({ merchantId: a.merchantId, kind: a.kind, fileName: a.fileName.replace(/[^\p{L}\p{N}._ -]/gu, "_").slice(0, 120) || "document", mime, size: a.bytes.length, data: `data:${mime};base64,${a.bytes.toString("base64")}`, uploadedBy: actor.userId })
    .returning({ id: merchantDocuments.id, kind: merchantDocuments.kind, fileName: merchantDocuments.fileName, size: merchantDocuments.size, createdAt: merchantDocuments.createdAt });
  return doc;
}

/** The latest document of each kind (without the file itself). */
export async function currentDocuments(q: Q, merchantId: string) {
  const rows = await q
    .select({ id: merchantDocuments.id, kind: merchantDocuments.kind, fileName: merchantDocuments.fileName, mime: merchantDocuments.mime, size: merchantDocuments.size, createdAt: merchantDocuments.createdAt })
    .from(merchantDocuments)
    .where(eq(merchantDocuments.merchantId, merchantId))
    .orderBy(desc(merchantDocuments.createdAt));
  const latest = new Map<DocKind, (typeof rows)[number]>();
  for (const r of rows) if (!latest.has(r.kind)) latest.set(r.kind, r);
  return latest;
}

/** One document's file, for the merchant who sent it and for operations. */
export async function documentFile(q: Q, id: string, actor: Actor) {
  const [d] = await q.select().from(merchantDocuments).where(eq(merchantDocuments.id, id));
  if (!d || !canSee(actor, d.merchantId)) return null;
  return d;
}

/** The merchant sends their papers for review. */
export async function submitKyc(q: Q, merchantId: string, actor: Actor) {
  if (!canSee(actor, merchantId)) throw new DomainError("Not allowed");
  const docs = await currentDocuments(q, merchantId);
  const missing = REQUIRED_DOCS.filter((k) => !docs.has(k));
  if (missing.length) throw new DomainError(`Still missing: ${missing.map((k) => DOC_LABEL[k]).join("; ")}`);
  const [m] = await q.update(merchants).set({ kycStatus: "submitted", kycNote: "", kycAt: new Date() }).where(and(eq(merchants.id, merchantId), inArray(merchants.kycStatus, ["none", "rejected", "approved"]))).returning();
  if (!m) throw new DomainError("Your papers are already waiting for review");
  await notify(q, await admins(q), "kyc_submitted", { name: m.name }, { merchantId }, `${merchantId}:kyc:${Date.now()}`);
  return m;
}

/** Operations approve or reject, with a reason the merchant sees. */
export async function reviewKyc(q: Q, merchantId: string, decision: "approved" | "rejected", note: string, actor: Actor) {
  if (actor.role !== "admin") throw new DomainError("Only operations review papers");
  if (decision === "rejected" && note.trim().length < 5) throw new DomainError("Say what is wrong, so the merchant can fix it");
  const [m] = await q.update(merchants).set({ kycStatus: decision, kycNote: note.trim().slice(0, 300), kycAt: new Date() }).where(eq(merchants.id, merchantId)).returning();
  if (!m) throw new DomainError("Merchant not found");
  await notify(q, await merchantUsers(q, merchantId), decision === "approved" ? "kyc_approved" : "kyc_rejected", { note: m.kycNote }, { merchantId }, `${merchantId}:kyc:${decision}:${Date.now()}`);
  return m;
}

/** Called before any payout to the merchant. */
export async function assertCanBePaid(q: Q, merchantId: string) {
  if (!(await getKycPolicy(q)).requiredForPayouts) return;
  const [m] = await q.select({ status: merchants.kycStatus }).from(merchants).where(eq(merchants.id, merchantId));
  if (m?.status !== "approved") throw new DomainError(m?.status === "submitted" ? "Payouts start once your papers are checked" : "Send your papers for verification before asking for a payout");
}

/** The payout account changed: a verified merchant goes back to review. */
export async function payoutAccountChanged(q: Q, merchantId: string) {
  const [m] = await q.update(merchants).set({ kycStatus: "submitted", kycNote: "Payout account changed", kycAt: new Date() }).where(and(eq(merchants.id, merchantId), eq(merchants.kycStatus, "approved"))).returning();
  if (m) await notify(q, await admins(q), "kyc_submitted", { name: m.name }, { merchantId }, `${merchantId}:kyc:account:${Date.now()}`);
}

export function listKycQueue(q: Q) {
  return q.select({ id: merchants.id, name: merchants.name, phone: merchants.phone, at: merchants.kycAt, note: merchants.kycNote }).from(merchants).where(eq(merchants.kycStatus, "submitted")).orderBy(merchants.kycAt);
}
