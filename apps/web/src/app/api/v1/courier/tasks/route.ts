import { auth, json, route } from "@/lib/api";
import { getDb } from "@/server/db";
import { cashLimitOf } from "@/server/services/money";
import { getDeliverySettings } from "@/server/services/delivery";
import { courierCash } from "@/server/services/ledger";
import { listParcels } from "@/server/services/parcels";

export const GET = route(async (req) => {
  const s = await auth(req, "courier");
  const db = await getDb();
  const [tasks, cash, cfg] = await Promise.all([listParcels(db, { courierId: s.userId, status: ["pickup_assigned", "out_for_delivery", "return_initiated"] }), courierCash(db, s.userId), getDeliverySettings(db)]);
  const limit = await cashLimitOf(db, s.userId);
  return json({
    cashToHandOver: cash,
    /** Most cash the courier may hold before getting no new cash deliveries; 0: no limit. */
    cashLimit: limit,
    /** When true, a delivery needs the recipient's code, a photo or a signature. */
    proofRequired: cfg.proof === "required",
    pickups: tasks.filter((t) => t.status === "pickup_assigned"),
    deliveries: tasks.filter((t) => t.status === "out_for_delivery"),
    /** Goods taken back from recipients (partial deliveries, exchanges): hand them in at the hub. */
    returns: tasks.filter((t) => t.status === "return_initiated"),
  });
});
