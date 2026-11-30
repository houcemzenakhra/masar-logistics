import { eq } from "drizzle-orm";
import { confirmOrdersSettingAction } from "@/app/actions";
import { ActionForm, Submit } from "@/components/forms";
import { Card, CardHeader, PageHeader } from "@/components/ui";
import { t } from "@/lib/i18n";
import { requireRole } from "@/lib/session";
import { getDb } from "@/server/db";
import { merchants } from "@/server/schema";
import { getContract } from "@/server/services/contracts";
import { getTiers } from "@/server/services/parcels";
import { money } from "@/lib/format";

export default async function MerchantSettings() {
  const s = await requireRole("merchant");
  const db = await getDb();
  const [[m], contract, tiers] = await Promise.all([db.select().from(merchants).where(eq(merchants.id, s.merchantId!)), getContract(db, s.merchantId!), getTiers(db)]);
  const label = { local: "Same wilaya", north: "North", highlands: "Highlands", south: "South" } as const;
  return (
    <>
      <PageHeader title={t("Settings")} subtitle={t("How your orders are handled.")} />
      <Card className="max-w-2xl">
        <CardHeader title={t("Order confirmation")} hint={t("Cuts refusals at the door: an order is only picked up once the recipient has said yes.")} />
        <ActionForm action={confirmOrdersSettingAction} className="space-y-4 p-5">
          <label className="flex items-start gap-3">
            <input type="checkbox" name="confirmOrders" defaultChecked={m.confirmOrders} className="mt-0.5 size-4 shrink-0 accent-accent" />
            <span className="text-sm">
              <span className="font-medium">{t("Ask recipients to confirm each new order")}</span>
              <span className="block text-muted">{t("They get a text message with a link to confirm or cancel. A cancelled order costs you nothing. You can also confirm an order yourself after calling them.")}</span>
            </span>
          </label>
          <Submit>{t("Save")}</Submit>
        </ActionForm>
      </Card>
      {contract && (
        <Card className="mt-5 max-w-2xl">
          <CardHeader title={t("Your rates")} hint={contract.note || t("Agreed with Masar. They apply to new orders.")} />
          <div className="space-y-4 p-5 text-sm">
            <table className="w-full">
              <thead><tr className="text-[12px] text-muted"><th className="pb-2 text-start font-normal">{t("Tier")}</th><th className="pb-2 text-end font-normal">{t("Base")}</th><th className="pb-2 text-end font-normal">{t("Per extra kg")}</th><th className="pb-2 text-end font-normal">{t("Return fee")}</th></tr></thead>
              <tbody>
                {tiers.map((tier) => {
                  const r = contract.tiers[tier.key] ?? tier;
                  return (
                    <tr key={tier.key} className="border-t border-line">
                      <td className="py-2">{t(label[tier.key])}</td>
                      <td className="tnum py-2 text-end">{money(r.base)}</td>
                      <td className="tnum py-2 text-end">{money(r.perExtraKg)}</td>
                      <td className="tnum py-2 text-end">{money(r.returnFee)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {contract.volume.length > 0 && <p>{t("Volume discount:")} {contract.volume.map((v) => t("{p}% from {n} parcels in the month", { p: v.pct, n: v.from })).join(" · ")}</p>}
            {contract.codBp > 0 && <p>{t("Fee on cash collected: {p}% (at least {m} DZD)", { p: contract.codBp / 100, m: money(contract.codMin) })}</p>}
          </div>
        </Card>
      )}
    </>
  );
}
