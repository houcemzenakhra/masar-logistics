import { auth, json, route } from "@/lib/api";
import { baseUrl } from "@/lib/session";
import { getDb } from "@/server/db";
import { getParcel, DomainError } from "@/server/services/parcels";
import { startParcelPayment } from "@/server/services/payments";

/**
 * A card payment link (CIB, Edahabia) for the parcel's cash-on-delivery amount, to send to the
 * customer. It stays valid 30 minutes; asking again within that time returns the same link.
 */
export const POST = route(async (req, ctx: { params: Promise<{ id: string }> }) => {
  const s = await auth(req, "merchant", "admin");
  const db = await getDb();
  const p = await getParcel(db, { id: (await ctx.params).id });
  if (!p || (s.role === "merchant" && p.merchantId !== s.merchantId)) throw new DomainError("Parcel not found");
  const lang = req.headers.get("accept-language")?.slice(0, 2);
  const { url } = await startParcelPayment(db, p.id, { base: await baseUrl(), locale: lang === "ar" || lang === "en" ? lang : "fr" });
  return json({ url });
});
