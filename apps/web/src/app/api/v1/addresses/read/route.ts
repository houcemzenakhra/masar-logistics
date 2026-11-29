import { z } from "zod";
import { auth, fail, json, route } from "@/lib/api";
import { getDb } from "@/server/db";
import { readAddress } from "@/server/services/address";
import { LIMITS, rateLimit } from "@/server/services/security";

const Body = z.object({ text: z.string().min(3).max(300) });

/**
 * Reads an address as the customer wrote it and returns the wilaya and commune of the directory,
 * the street and a landmark, with how sure the reading is (`high`, `medium`, `low`).
 */
export const POST = route(async (req) => {
  const s = await auth(req, "merchant", "admin");
  const { text } = Body.parse(await req.json());
  const db = await getDb();
  const lim = await rateLimit(db, [LIMITS.addressRead(s.userId)]);
  if (!lim.ok) return fail(429, "Too many addresses read in the last hour. Try again later.");
  return json(await readAddress(db, text));
});
