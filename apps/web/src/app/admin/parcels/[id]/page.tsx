import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ParcelDetail } from "@/components/parcel-detail";
import { t } from "@/lib/i18n";
import { requireStaff } from "@/lib/session";
import { getDb } from "@/server/db";
import { getRiskPolicy } from "@/server/services/risk";
import { paymentsOn } from "@/server/services/payments";
import { listCouriers } from "@/server/services/directory";
import { getBag } from "@/server/services/linehaul";
import { listClaims } from "@/server/services/claims";
import { listProofs } from "@/server/services/delivery";
import { getParcel } from "@/server/services/parcels";
import { listRequests } from "@/server/services/recipient";
import { linkedParcels, recipientHistory } from "@/server/services/returns";
import { listSms } from "@/server/services/sms";

export default async function AdminParcel({ params }: { params: Promise<{ id: string }> }) {
  const s = await requireStaff("parcels", "hub");
  const db = await getDb();
  const [p, couriers] = await Promise.all([getParcel(db, { id: (await params).id }), listCouriers(db)]);
  if (!p) notFound();
  const [bag, sms, proofs, requests, claims, history, linked] = await Promise.all([
    p.bagId ? getBag(db, p.bagId) : null,
    listSms(db, { parcelId: p.id, limit: 20 }),
    listProofs(db, p.id),
    listRequests(db, p.id),
    listClaims(db, { merchantId: p.merchantId }).then((c) => c.filter((x) => x.parcelId === p.id)),
    recipientHistory(db, p.id, s),
    linkedParcels(db, p),
  ]);
  return (
    <>
      <Link href="/admin/parcels" className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink"><ArrowLeft size={15} className="rtl:-scale-x-100" /> {t("Parcels")}</Link>
      <ParcelDetail p={p} session={s} couriers={couriers.filter((c) => c.isActive)} bag={bag} sms={sms} door={{ proofs, requests, claims }} returns={{ history, ...linked }} riskPolicy={await getRiskPolicy(db)} cardPayments={paymentsOn()} />
    </>
  );
}
