import { CreditCard } from "lucide-react";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { demoPayAction } from "@/app/actions";
import { ActionForm, Submit } from "@/components/forms";
import { Card, Logo } from "@/components/ui";
import { money } from "@/lib/format";
import { initLocale, t } from "@/lib/i18n";
import { getDb } from "@/server/db";
import { parcels, payments } from "@/server/schema";
import { demoPayments } from "@/server/services/payments";

export const metadata = { title: "Test payment", robots: { index: false } };

/** Stands in for the Chargily checkout on test sites (PAYMENTS_DEMO=1). No card, no money. */
export default async function DemoPay({ params }: { params: Promise<{ id: string }> }) {
  if (!demoPayments()) notFound();
  await initLocale();
  const db = await getDb();
  const [pay] = await db.select().from(payments).where(eq(payments.id, (await params).id));
  if (!pay) notFound();
  const tracking = pay.parcelId ? (await db.select({ tracking: parcels.tracking }).from(parcels).where(eq(parcels.id, pay.parcelId)))[0]?.tracking : null;
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-6 px-4 py-10">
      <Logo />
      <Card className="p-6">
        <p className="rounded-lg bg-warn-soft px-3 py-2 text-sm font-medium text-warn">{t("Test payment: no card is charged and no money moves.")}</p>
        <div className="mt-5 flex items-center gap-3">
          <CreditCard className="text-accent" size={22} aria-hidden />
          <div>
            <p className="text-sm text-muted">{tracking ? t("Parcel {x}", { x: tracking }) : t("Masar balance")}</p>
            <p className="text-2xl font-semibold tnum">{money(pay.amount)} <span className="text-base font-normal text-muted">{t("DZD")}</span></p>
          </div>
        </div>
        {pay.status === "pending" ? (
          <div className="mt-6 flex flex-wrap gap-2">
            <ActionForm action={demoPayAction}>
              <input type="hidden" name="paymentId" value={pay.id} />
              <input type="hidden" name="outcome" value="paid" />
              <Submit>{t("Pay (test)")}</Submit>
            </ActionForm>
            <ActionForm action={demoPayAction}>
              <input type="hidden" name="paymentId" value={pay.id} />
              <input type="hidden" name="outcome" value="cancel" />
              <Submit variant="ghost">{t("Cancel")}</Submit>
            </ActionForm>
          </div>
        ) : (
          <p className="mt-6 text-sm text-ink-2">{t("This payment is already closed.")}</p>
        )}
      </Card>
    </main>
  );
}
