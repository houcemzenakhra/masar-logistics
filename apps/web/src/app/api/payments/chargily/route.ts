import { getDb } from "@/server/db";
import { markPaid, markUnpaid, provider, verifyChargily } from "@/server/services/payments";

/**
 * Chargily Pay webhook. The body is signed with our secret key; a paid checkout is also checked
 * with Chargily before money is booked, so a replayed or forged message cannot pay for a parcel.
 */
export async function POST(req: Request) {
  const raw = await req.text();
  if (!verifyChargily(raw, req.headers.get("signature"))) return Response.json({ error: "Bad signature" }, { status: 403 });
  let event: { type?: string; data?: { id?: string } };
  try {
    event = JSON.parse(raw);
  } catch {
    return Response.json({ error: "Bad body" }, { status: 400 });
  }
  const id = event.data?.id;
  if (!id) return Response.json({ ok: true });
  const db = await getDb();
  const pv = provider(db);
  try {
    if (event.type === "checkout.paid" && pv) {
      const s = await pv.status(id);
      if (s.status === "paid") await markPaid(db, id, s.amount);
    } else if (event.type === "checkout.failed") await markUnpaid(db, id, "failed");
    else if (event.type === "checkout.canceled" || event.type === "checkout.expired") await markUnpaid(db, id, "canceled");
  } catch (e) {
    // Unknown checkouts (another site on the same account) are acknowledged; anything else is retried.
    if (e instanceof Error && /Unknown payment/.test(e.message)) return Response.json({ ok: true, ignored: true });
    throw e;
  }
  return Response.json({ ok: true });
}
