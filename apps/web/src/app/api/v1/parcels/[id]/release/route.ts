import { auth, json, route } from "@/lib/api";
import { kickOutbox } from "@/lib/kick";
import { getDb } from "@/server/db";
import { releaseHold } from "@/server/services/risk";

/** Sends an order held for its risk anyway. The merchant takes the risk of a return. */
export const POST = route(async (req, ctx: { params: Promise<{ id: string }> }) => {
  const s = await auth(req, "merchant", "admin");
  await releaseHold(await getDb(), (await ctx.params).id, s);
  kickOutbox();
  return json({ ok: true, riskHold: false });
});
