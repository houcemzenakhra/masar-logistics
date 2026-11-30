import Link from "next/link";
import { cardSettlementAction, markRefundedAction } from "@/app/actions";
import { FinanceNav } from "@/components/finance-nav";
import { ActionForm, Submit } from "@/components/forms";
import { Badge, Card, CardHeader, Field, Input, Mono, PageHeader, Stat, Table, Td } from "@/components/ui";
import { dateTime, money } from "@/lib/format";
import { t } from "@/lib/i18n";
import { requireStaff } from "@/lib/session";
import { getDb } from "@/server/db";
import { cardTotals, demoPayments, listPayments, paymentsOn } from "@/server/services/payments";

const STATUS = { pending: ["Waiting", "neutral"], paid: ["Paid", "success"], failed: ["Failed", "danger"], canceled: ["Cancelled", "neutral"], refund_due: ["Refund due", "warn"], refunded: ["Refunded", "neutral"] } as const;

/** Card payments through Chargily: refunds to make, payouts to record, and the latest payments. */
export default async function CardPayments() {
  await requireStaff("finance");
  const db = await getDb();
  const [totals, due, recent] = await Promise.all([cardTotals(db), listPayments(db, { status: ["refund_due"] }), listPayments(db, { limit: 50 })]);
  return (
    <>
      <PageHeader title={t("Finance")} subtitle={t("Card payments (CIB, Edahabia) through Chargily Pay.")} />
      <FinanceNav here="/admin/finance/cards" />
      {!paymentsOn() ? (
        <p className="mb-5 rounded-2xl bg-warn-soft px-4 py-3 text-sm text-warn">{t("Card payments are off. Set CHARGILY_SECRET_KEY to turn them on.")}</p>
      ) : demoPayments() ? (
        <p className="mb-5 rounded-2xl bg-warn-soft px-4 py-3 text-sm text-warn">{t("Test mode: payments go through a demo page and no money moves.")}</p>
      ) : null}
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3">
        <Stat label={t("Paid by card, 30 days")} value={money(totals.paid30)} unit={t("DZD")} />
        <Stat tone="accent" label={t("Waiting to be paid out by Chargily")} value={money(totals.clearing)} unit={t("DZD")} />
        <Stat label={t("Refunds to make")} value={money(totals.refundDue)} unit={t("DZD")} />
      </div>
      <div className="mt-5 grid gap-5 lg:grid-cols-[1fr_360px]">
        <div className="min-w-0 space-y-5">
          <Card>
            <CardHeader title={t("Refunds to make")} hint={t("Paid by card but not delivered. Refund the customer from the Chargily dashboard, then record it here.")} />
            <Table head={[t("Parcel"), t("Merchant"), t("Amount"), ""]} empty={due.length === 0}>
              {due.map(({ p, tracking, merchant }) => (
                <tr key={p.id} className="border-b border-line last:border-0">
                  <Td>{p.parcelId ? <Link href={`/admin/parcels/${p.parcelId}`}><Mono>{tracking}</Mono></Link> : "—"}<p className="text-[12px] text-muted">{dateTime(p.paidAt ?? p.createdAt)}</p></Td>
                  <Td className="text-ink-2">{merchant}</Td>
                  <Td className="tnum">{money(p.amount)} {t("DZD")}</Td>
                  <Td>
                    <ActionForm action={markRefundedAction} className="flex flex-wrap items-center gap-2">
                      <input type="hidden" name="paymentId" value={p.id} />
                      <Input name="note" placeholder={t("Reference (optional)")} className="!h-9 !w-40" />
                      <Submit size="sm">{t("Mark refunded")}</Submit>
                    </ActionForm>
                  </Td>
                </tr>
              ))}
            </Table>
          </Card>
          <Card>
            <CardHeader title={t("Latest card payments")} />
            <Table head={[t("Date"), t("For"), t("Merchant"), t("Amount"), t("Status")]} empty={recent.length === 0}>
              {recent.map(({ p, tracking, merchant }) => (
                <tr key={p.id} className="border-b border-line last:border-0">
                  <Td className="whitespace-nowrap text-ink-2">{dateTime(p.paidAt ?? p.createdAt)}</Td>
                  <Td>{tracking ? <Mono>{tracking}</Mono> : t("Merchant balance")}</Td>
                  <Td className="text-ink-2">{merchant}</Td>
                  <Td className="tnum">{money(p.amount)}</Td>
                  <Td><Badge tone={STATUS[p.status][1]}>{t(STATUS[p.status][0])}</Badge>{p.provider === "demo" && <span className="ms-1.5 text-[12px] text-muted">{t("test")}</span>}</Td>
                </tr>
              ))}
            </Table>
          </Card>
        </div>
        <Card className="self-start">
          <CardHeader title={t("Record a payout from Chargily")} hint={t("When Chargily pays card money into the company's account. The fee is what it kept.")} />
          <ActionForm action={cardSettlementAction} className="space-y-4 p-5">
            <Field label={t("Received (DZD)")}><Input name="received" type="number" min={1} required className="tnum" /></Field>
            <Field label={t("Fee (DZD)")}><Input name="fee" type="number" min={0} defaultValue={0} className="tnum" /></Field>
            <Field label={t("Bank reference")}><Input name="reference" required dir="ltr" /></Field>
            <Submit>{t("Record payout")}</Submit>
          </ActionForm>
        </Card>
      </div>
    </>
  );
}
