import Link from "next/link";
import { releaseHoldAction, riskPolicyAction, transitionAction } from "@/app/actions";
import { ActionForm, Submit } from "@/components/forms";
import { riskReasonText } from "@/components/parcel-detail";
import { Badge, Card, CardHeader, Field, Input, Money, Mono, PageHeader, Table, Td } from "@/components/ui";
import { dateTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { canUse } from "@/lib/staff";
import { requireStaff } from "@/lib/session";
import { getDb } from "@/server/db";
import { listMerchants } from "@/server/services/directory";
import { getRiskPolicy, heldOrders, riskOutcomes } from "@/server/services/risk";

const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "—");

/**
 * Cash-on-delivery risk: the orders on hold, the thresholds, and whether the score works (do
 * high-risk orders really come back more often?).
 */
export default async function Risk() {
  const s = await requireStaff("parcels");
  const db = await getDb();
  const [policy, held, outcomes, merchants] = await Promise.all([getRiskPolicy(db), heldOrders(db), riskOutcomes(db), listMerchants(db)]);
  const name = (id: string) => merchants.find((m) => m.id === id)?.name ?? "";
  const rows = (["low", "medium", "high"] as const).map((k) => ({ k, ...outcomes[k], total: outcomes[k].delivered + outcomes[k].returned }));

  return (
    <>
      <PageHeader title={t("Delivery risk")} subtitle={t("Cash-on-delivery orders likely to come back, from what happened to the recipient's earlier orders.")} />
      <div className="grid gap-5 lg:grid-cols-[1fr_340px]">
        <div className="min-w-0 space-y-5">
          <Card>
            <CardHeader title={t("On hold")} hint={t("Not picked up until the merchant or you send them anyway.")} />
            <Table head={[t("Order"), t("Merchant"), t("To collect"), t("Why"), ""]} empty={held.length === 0}>
              {held.map((p) => (
                <tr key={p.id} className="border-b border-line last:border-0 align-top">
                  <Td>
                    <Link href={`/admin/parcels/${p.id}`} className="font-medium hover:text-accent">{p.recipientName}</Link>
                    <Mono>{p.tracking}</Mono>
                    <p className="text-[12px] text-muted">{dateTime(p.createdAt)}</p>
                  </Td>
                  <Td className="text-ink-2">{name(p.merchantId)}</Td>
                  <Td><Money value={p.codAmount} /></Td>
                  <Td>
                    <Badge tone="danger">{t("Score")} <span className="tnum">{p.riskScore}</span></Badge>
                    <ul className="mt-1.5 space-y-0.5 text-[13px] text-ink-2">{p.riskReasons.filter((r) => r.code !== "delivered").map((r) => <li key={r.code}>{riskReasonText(r)}</li>)}</ul>
                  </Td>
                  <Td>
                    <div className="flex flex-col gap-2">
                      <ActionForm action={releaseHoldAction}><input type="hidden" name="parcelId" value={p.id} /><Submit size="sm">{t("Send anyway")}</Submit></ActionForm>
                      <ActionForm action={transitionAction}><input type="hidden" name="parcelId" value={p.id} /><input type="hidden" name="to" value="cancelled" /><Submit size="sm" variant="ghost">{t("Cancel")}</Submit></ActionForm>
                    </div>
                  </Td>
                </tr>
              ))}
            </Table>
          </Card>

          <Card>
            <CardHeader title={t("Does the score work?")} hint={t("Orders finished in the last 90 days, by the level they had when made. High-risk orders should come back far more often than low-risk ones.")} />
            <Table head={[t("Level"), t("Delivered"), t("Returned"), t("Return rate")]}>
              {rows.map((r) => (
                <tr key={r.k} className="border-b border-line last:border-0">
                  <Td><Badge tone={r.k === "high" ? "danger" : r.k === "medium" ? "warn" : "success"}>{t(r.k === "high" ? "High risk" : r.k === "medium" ? "Medium risk" : "Low risk")}</Badge></Td>
                  <Td className="tnum">{r.delivered}</Td>
                  <Td className="tnum">{r.returned}</Td>
                  <Td className="tnum font-medium">{pct(r.returned, r.total)}</Td>
                </tr>
              ))}
            </Table>
          </Card>
        </div>

        <div className="space-y-5">
          <Card>
            <CardHeader title={t("Thresholds")} hint={t("Scores go from 0 to 100. Prepaid orders are never held.")} />
            {canUse(s.staffRole, "settings") ? (
              <ActionForm action={riskPolicyAction} className="space-y-4 p-5">
                <label className="flex items-start gap-3 text-sm">
                  <input type="checkbox" name="enabled" defaultChecked={policy.enabled} className="mt-0.5 size-4 accent-accent" />
                  <span><span className="font-medium">{t("Use the risk score")}</span><span className="block text-muted">{t("Off: orders follow only the merchant's own confirmation setting.")}</span></span>
                </label>
                <Field label={t("Ask the recipient to confirm from")} hint={t("Even when the merchant does not ask for confirmations.")}>
                  <Input name="confirmAt" type="number" min={1} max={100} defaultValue={policy.confirmAt} className="tnum" />
                </Field>
                <Field label={t("Hold the order from")} hint={t("The merchant decides whether to send it.")}>
                  <Input name="holdAt" type="number" min={1} max={100} defaultValue={policy.holdAt} className="tnum" />
                </Field>
                <Submit>{t("Save")}</Submit>
              </ActionForm>
            ) : (
              <dl className="space-y-2 p-5 text-sm">
                <div className="flex justify-between"><dt className="text-muted">{t("Ask the recipient to confirm from")}</dt><dd className="tnum">{policy.confirmAt}</dd></div>
                <div className="flex justify-between"><dt className="text-muted">{t("Hold the order from")}</dt><dd className="tnum">{policy.holdAt}</dd></div>
              </dl>
            )}
          </Card>
          <Card className="p-5 text-sm text-ink-2">
            <h2 className="text-[15px] font-semibold text-ink">{t("What raises the score")}</h2>
            <ul className="mt-2 list-disc space-y-1 ps-5">
              <li>{t("Earlier orders to the phone refused at the door, or returned because nobody answered")}</li>
              <li>{t("Order confirmations the recipient declined")}</li>
              <li>{t("Several orders on the way to the same phone")}</li>
              <li>{t("A phone number that is not a valid mobile")}</li>
              <li>{t("A high amount, more so for a first order")}</li>
            </ul>
            <p className="mt-2">{t("Each earlier order delivered lowers it.")}</p>
          </Card>
        </div>
      </div>
    </>
  );
}
