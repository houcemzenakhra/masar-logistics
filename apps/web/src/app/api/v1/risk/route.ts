import { z } from "zod";
import { auth, json, route } from "@/lib/api";
import { getDb } from "@/server/db";
import { assessOrder, heldOrders } from "@/server/services/risk";
import { normalizeMobile } from "@/server/phone";

const Query = z.object({ phone: z.string().min(6).max(20), cod: z.coerce.number().int().min(0).max(10_000_000) });

/**
 * `GET ?phone=…&cod=…`: the risk score a new order to this phone would get, before creating it.
 * Without a phone: the merchant's orders on hold.
 */
export const GET = route(async (req) => {
  const s = await auth(req, "merchant", "admin");
  const url = new URL(req.url);
  const db = await getDb();
  if (!url.searchParams.get("phone")) return json({ held: await heldOrders(db, s.role === "merchant" ? s.merchantId! : undefined) });
  const q = Query.parse(Object.fromEntries(url.searchParams));
  const phone = normalizeMobile(q.phone);
  const r = await assessOrder(db, { phone: phone ?? q.phone, cod: q.cod, validPhone: !!phone, communeChosen: true });
  return json({ score: r.score, level: r.level, reasons: r.reasons });
});
