/**
 * The address reader: turns an address as a customer wrote it ("cité 500 logts bab ezzouar
 * près de la mosquée", "حي 1200 مسكن الشراقة") into a wilaya, a commune of the directory, the
 * street and a landmark. Place names in the text are matched first; when that is not enough and an
 * AI model is configured (Vercel AI Gateway), the model reads it, and its answer is checked
 * against the directory, so it can never invent a commune. Answers are cached.
 */
import { generateText, Output } from "ai";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Q } from "../db";
import { addressLookups, communes, wilayas } from "../schema";
import { guessPlace, matchCommune, norm, type C, type W } from "./imports";

export type ReadAddress = {
  wilayaId: number | null;
  communeId: number | null;
  wilaya: string | null;
  commune: string | null;
  communeAr: string | null;
  /** Street, building, district: what the courier needs besides the commune. */
  street: string;
  landmark: string;
  /** high: both places named plainly; medium: read by the model or spelled loosely; low: not found. */
  confidence: "high" | "medium" | "low";
  source: "rules" | "ai" | "none";
};

/** What the model is asked to give back. */
const AiAnswer = z.object({
  wilayaId: z.number().int().min(0).max(69).describe("Number of the wilaya from the list, or 0 if it cannot be told"),
  commune: z.string().describe("The commune (baladiya) as written, in Latin letters if possible; empty if none"),
  street: z.string().describe("Street, district (cité, hay), building and floor, without the commune and wilaya"),
  landmark: z.string().describe("A nearby landmark the text mentions (mosque, school, pharmacy...), or empty"),
});
export type AiAnswer = z.infer<typeof AiAnswer>;
export type AiReader = (text: string, list: W[]) => Promise<AiAnswer | null>;

export const aiConfigured = () => !!(process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN);
const MODEL = () => process.env.AI_ADDRESS_MODEL || "anthropic/claude-haiku-5.5";

/** The model call. Replaced in tests. */
export const gatewayReader: AiReader = async (text, list) => {
  if (!aiConfigured()) return null;
  const { output } = await generateText({
    model: MODEL(),
    output: Output.object({ schema: AiAnswer }),
    temperature: 0,
    maxRetries: 1,
    abortSignal: AbortSignal.timeout(12_000),
    system:
      "You read delivery addresses in Algeria, written in French, Arabic, Darija or a mix, often with spelling mistakes. " +
      "Identify the wilaya (use its number from the list) and the commune (baladiya). A district (cité, hay, quartier) is not a commune: " +
      "use the commune it belongs to when you know it. If the text names only a well-known city, that city is usually the commune. " +
      "Never guess a wilaya the text does not support. Wilayas: " +
      list.map((w) => `${w.id} ${w.name} (${w.nameAr})`).join("; "),
    prompt: text,
  });
  return output ?? null;
};

const keyOf = (text: string) => createHash("sha256").update(norm(text)).digest("hex");

/** Removes the place names already identified, to keep the street part. */
function streetPart(text: string, names: (string | null | undefined)[]) {
  let s = text;
  for (const n of names.filter(Boolean) as string[]) s = s.replace(new RegExp(`[,\\s-]*\\b${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "giu"), "");
  return s.replace(/\s{2,}/g, " ").replace(/^[\s,.-]+|[\s,.-]+$/g, "").trim();
}

function answer(w: W | undefined | null, c: C | undefined | null, street: string, landmark: string, confidence: ReadAddress["confidence"], source: ReadAddress["source"]): ReadAddress {
  return { wilayaId: w?.id ?? null, communeId: c?.id ?? null, wilaya: w?.name ?? null, commune: c?.name ?? null, communeAr: c?.nameAr ?? null, street, landmark, confidence, source };
}

/** Reads one address. `ref` saves loading the directory again when reading many. */
export async function readAddress(q: Q, text: string, opts: { reader?: AiReader; ref?: { wilayas: W[]; communes: C[] } } = {}): Promise<ReadAddress> {
  const raw = text.trim().slice(0, 300);
  if (raw.length < 3) return answer(null, null, raw, "", "low", "none");
  const ref = opts.ref ?? { wilayas: await q.select({ id: wilayas.id, name: wilayas.name, nameAr: wilayas.nameAr, zone: wilayas.zone, hubId: wilayas.hubId }).from(wilayas), communes: await q.select({ id: communes.id, wilayaId: communes.wilayaId, name: communes.name, nameAr: communes.nameAr }).from(communes) };

  const g = guessPlace(raw, ref);
  // Only the city named ("Oran, hay es salem"): the district may be in a neighbouring commune.
  const seatOnly = !!g.wilaya && !!g.commune && norm(g.commune.name) === norm(g.wilaya.name);
  const byRules = g.wilaya && g.commune ? answer(g.wilaya, g.commune, streetPart(raw, [g.commune.name, g.commune.nameAr, g.wilaya.name, g.wilaya.nameAr]), "", seatOnly ? "medium" : "high", "rules") : null;
  if (byRules && !seatOnly) return byRules;

  const reader = opts.reader ?? gatewayReader;
  const fallback = byRules ?? (g.wilaya ? answer(g.wilaya, null, streetPart(raw, [g.wilaya.name, g.wilaya.nameAr]), "", "low", "rules") : answer(null, null, raw, "", "low", "none"));
  if (reader === gatewayReader && !aiConfigured()) return fallback;

  const key = keyOf(raw);
  if (!opts.reader) {
    const [hit] = await q.select().from(addressLookups).where(eq(addressLookups.key, key));
    if (hit) return hit.result as ReadAddress;
  }
  let ai: AiAnswer | null = null;
  try {
    ai = await reader(raw, ref.wilayas);
  } catch (e) {
    console.error("address reader failed", e);
  }
  if (!ai) return fallback;

  // The model's answer is only a reading: the wilaya must exist, and the commune must be in it.
  const w = ref.wilayas.find((x) => x.id === ai.wilayaId) ?? g.wilaya ?? null;
  const pool = w ? ref.communes.filter((c) => c.wilayaId === w.id) : [];
  let c: C | null = null;
  if (w && ai.commune.trim()) c = matchCommune(ai.commune, pool).commune;
  if (w && !c) c = g.commune && g.commune.wilayaId === w.id ? g.commune : null;
  if (w && !c) c = pool.find((x) => norm(x.name) === norm(w.name)) ?? null; // the wilaya's seat, when named alone
  const out = answer(w, c, ai.street.trim() || raw, ai.landmark.trim(), w && c ? "medium" : "low", "ai");
  if (!opts.reader) await q.insert(addressLookups).values({ key, result: out }).onConflictDoNothing();
  return out;
}
