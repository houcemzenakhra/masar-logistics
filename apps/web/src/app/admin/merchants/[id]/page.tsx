import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { clearContractAction, contractAction, reviewKycAction } from "@/app/actions";
import { ActionForm, Submit } from "@/components/forms";
import { Badge, Card, CardHeader, Field, Input, PageHeader, Stat } from "@/components/ui";
import { KYC_BADGE } from "@/components/kyc-badge";
import { dateOnly, money } from "@/lib/format";
import { place, t } from "@/lib/i18n";
import { requireStaff } from "@/lib/session";
import { getDb } from "@/server/db";
import { merchants, wilayas } from "@/server/schema";
import { getContract, sentThisMonth, volumePct } from "@/server/services/contracts";
import { DOC_KINDS, DOC_LABEL, currentDocuments } from "@/server/services/kyc";
import { merchantOwed } from "@/server/services/ledger";
import { getTiers } from "@/server/services/parcels";

export const metadata = { title: "Merchant" };

const TIER_LABEL = { local: "Same wilaya", north: "North", highlands: "Highlands", south: "South" } as const;

/** One merchant: identity check and contract rates. */
export default async function MerchantDetail({ params }: { params: Promise<{ id: string }> }) {
  await requireStaff("merchants");
  const id = (await params).id;
  const db = await getDb();
  const [row] = await db.select({ m: merchants, wilaya: wilayas.name, wilayaAr: wilayas.nameAr }).from(merchants).innerJoin(wilayas, eq(merchants.wilayaId, wilayas.id)).where(eq(merchants.id, id));
  if (!row) notFound();
  const m = row.m;
  const [docs, contract, tiers, owed, sent] = await Promise.all([currentDocuments(db, id), getContract(db, id), getTiers(db), merchantOwed(db, id), sentThisMonth(db, id)]);
  const [label, tone] = KYC_BADGE[m.kycStatus];
  const steps = [...(contract?.volume ?? []), ...Array(4).fill(null)].slice(0, 4) as ({ from: number; pct: number } | null)[];
  return (
    <>
      <Link href="/admin/merchants" className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink"><ArrowLeft size={15} className="rtl:-scale-x-100" /> {t("Merchants")}</Link>
      <PageHeader title={m.name} subtitle={`${m.address ? `${m.address}, ` : ""}${place(row.wilaya, row.wilayaAr)}`} />
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <Stat label={t("Verification")} value={t(label)} />
        <Stat label={t("Parcels this month")} value={String(sent)} hint={contract?.volume.length ? t("Volume discount now: {x}%", { x: volumePct(contract, sent) }) : undefined} />
        <Stat label={owed >= 0 ? t("Owed to merchant") : t("Merchant owes")} value={money(Math.abs(owed))} unit={t("DZD")} />
        <Stat label={t("Payout account")} value={m.payoutMethod ? (m.payoutMethod === "ccp" ? "CCP" : "RIB") : "—"} hint={m.payoutAccount ? `⁦${m.payoutAccount}⁩ · ${m.payoutHolder}` : undefined} />
      </div>

      <div className="mt-5 grid gap-5 xl:grid-cols-2">
        <Card>
          <CardHeader title={t("Verification")} hint={m.kycAt ? t("Last change {d}", { d: dateOnly(m.kycAt) }) : undefined} />
          <div className="space-y-3 p-5">
            <p><Badge tone={tone}>{t(label)}</Badge>{m.kycNote && <span className="ms-2 text-sm text-ink-2">{t(m.kycNote)}</span>}</p>
            <ul className="divide-y divide-line rounded-xl ring-1 ring-line">
              {DOC_KINDS.map((k) => {
                const d = docs.get(k);
                return (
                  <li key={k} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-sm">
                    <span>{t(DOC_LABEL[k])}</span>
                    {d ? <a href={`/api/v1/merchant/documents/${d.id}`} target="_blank" rel="noopener" className="font-medium text-accent hover:underline">{t("Open")} · {dateOnly(d.createdAt)}</a> : <span className="text-muted">{t("Not sent")}</span>}
                  </li>
                );
              })}
            </ul>
            {(m.legalName || m.nif || m.rc) && <p className="text-[13px] text-muted">{[m.legalName, m.nif && `NIF ${m.nif}`, m.rc && `RC ${m.rc}`].filter(Boolean).join(" · ")}</p>}
            <ActionForm action={reviewKycAction} className="flex flex-wrap items-end gap-2 border-t border-line pt-4">
              <input type="hidden" name="merchantId" value={m.id} />
              <Field label={t("Reason, if you refuse")}><Input name="note" placeholder={t("e.g. The RIB is not readable")} className="!w-72" /></Field>
              <Submit name="decision" value="approved">{t("Verify")}</Submit>
              <Submit name="decision" value="rejected" variant="danger">{t("Refuse")}</Submit>
            </ActionForm>
          </div>
        </Card>

        <Card>
          <CardHeader title={t("Contract rates")} hint={t("Empty fields follow the public rates. Changes apply to new orders.")} />
          <ActionForm action={contractAction} className="space-y-5 p-5">
            <input type="hidden" name="merchantId" value={m.id} />
            <div className="overflow-x-auto">
              <table className="w-full min-w-[420px] text-sm">
                <thead>
                  <tr className="text-[12px] text-muted"><th className="pb-2 text-start font-normal">{t("Tier")}</th><th className="pb-2 font-normal">{t("Base")}</th><th className="pb-2 font-normal">{t("Per extra kg")}</th><th className="pb-2 font-normal">{t("Return fee")}</th></tr>
                </thead>
                <tbody>
                  {tiers.map((tier) => {
                    const own = contract?.tiers[tier.key];
                    return (
                      <tr key={tier.key}>
                        <td className="py-1.5 pe-2">{t(TIER_LABEL[tier.key])}</td>
                        {(["base", "perExtraKg", "returnFee"] as const).map((f) => (
                          <td key={f} className="px-1 py-1.5"><Input name={`${tier.key}.${f}`} inputMode="numeric" defaultValue={own?.[f] ?? ""} placeholder={String(tier[f])} aria-label={`${t(TIER_LABEL[tier.key])} ${f}`} className="tnum !h-9" /></td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <fieldset>
              <legend className="mb-2 text-sm font-medium">{t("Volume discount on the delivery fee")}</legend>
              <div className="space-y-2">
                {steps.map((st, i) => (
                  <div key={i} className="flex items-center gap-2 text-sm">
                    <span className="text-muted">{t("From")}</span>
                    <Input name={`v${i}.from`} inputMode="numeric" defaultValue={st?.from ?? ""} aria-label={t("Parcels in the month")} className="tnum !h-9 !w-20" />
                    <span className="text-muted">{t("parcels:")}</span>
                    <Input name={`v${i}.pct`} inputMode="numeric" defaultValue={st?.pct ?? ""} aria-label={t("Discount %")} className="tnum !h-9 !w-16" />
                    <span className="text-muted">%</span>
                  </div>
                ))}
              </div>
            </fieldset>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t("Fee on cash collected (%)")}><Input name="codPct" inputMode="decimal" defaultValue={contract ? contract.codBp / 100 : ""} placeholder="0" className="tnum" /></Field>
              <Field label={t("Minimum fee on cash (DZD)")}><Input name="codMin" inputMode="numeric" defaultValue={contract?.codMin ?? ""} placeholder="0" className="tnum" /></Field>
            </div>
            <Field label={t("Note (contract reference, end date…)")}><Input name="note" defaultValue={contract?.note ?? ""} /></Field>
            <div className="flex flex-wrap gap-2"><Submit>{t("Save rates")}</Submit></div>
          </ActionForm>
          {contract && (
            <ActionForm action={clearContractAction} className="border-t border-line px-5 py-4">
              <input type="hidden" name="merchantId" value={m.id} />
              <Submit size="sm" variant="ghost">{t("Back to public rates")}</Submit>
            </ActionForm>
          )}
        </Card>
      </div>
    </>
  );
}
