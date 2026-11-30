import { auth, json, route } from "@/lib/api";
import { getDb } from "@/server/db";
import { courierEarnings } from "@/server/services/money";

const thisMonth = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Algiers", year: "numeric", month: "2-digit" }).format(new Date());

/** The courier's pay this month so far (or `?month=2026-10`), cash held against the limit, and paid months. */
export const GET = route(async (req) => {
  const s = await auth(req, "courier");
  const m = new URL(req.url).searchParams.get("month");
  return json(await courierEarnings(await getDb(), s.userId, m && /^\d{4}-\d{2}$/.test(m) ? m : thisMonth()));
});
