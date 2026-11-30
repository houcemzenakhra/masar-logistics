import { CheckCircle2, Clock, FileText, XCircle } from "lucide-react";
import { submitKycAction, uploadDocumentAction } from "@/app/actions";
import { ActionForm, Submit } from "@/components/forms";
import { Badge, Card, CardHeader, PageHeader } from "@/components/ui";
import { dateOnly } from "@/lib/format";
import { t } from "@/lib/i18n";
import { requireRole } from "@/lib/session";
import { getDb } from "@/server/db";
import { merchants } from "@/server/schema";
import { DOC_KINDS, DOC_LABEL, REQUIRED_DOCS, currentDocuments } from "@/server/services/kyc";
import { eq } from "drizzle-orm";

export const metadata = { title: "Verification" };

const kb = (n: number) => `${Math.max(1, Math.round(n / 1024))} KB`;

/** The merchant sends the papers Masar needs before paying money out. */
export default async function Verification() {
  const s = await requireRole("merchant");
  const db = await getDb();
  const [[m], docs] = await Promise.all([db.select().from(merchants).where(eq(merchants.id, s.merchantId!)), currentDocuments(db, s.merchantId!)]);
  const missing = REQUIRED_DOCS.filter((k) => !docs.has(k));
  const locked = m.kycStatus === "submitted";
  const banner = {
    none: { icon: <FileText size={20} />, tone: "bg-paper text-ink-2 ring-line", text: t("Send the papers below to get paid. Operations check them within two working days.") },
    submitted: { icon: <Clock size={20} />, tone: "bg-info-soft text-info ring-info/20", text: m.kycNote === "Payout account changed" ? t("Your payout account changed, so we check it again before the next payout.") : t("Your papers are being checked. Payouts open once they are accepted.") },
    approved: { icon: <CheckCircle2 size={20} />, tone: "bg-success/10 text-success ring-success/20", text: t("Your account is verified. Payouts are open.") },
    rejected: { icon: <XCircle size={20} />, tone: "bg-danger-soft text-danger ring-danger/20", text: t("Your papers could not be accepted: {note}. Send the right ones and submit again.", { note: m.kycNote }) },
  }[m.kycStatus];
  return (
    <>
      <PageHeader title={t("Verification")} subtitle={t("Masar checks who it pays. Your papers are only seen by our operations team.")} />
      <div role="status" className={`mb-5 flex items-start gap-3 rounded-2xl px-4 py-3 text-sm font-medium ring-1 ring-inset ${banner.tone}`}>
        <span className="mt-0.5 shrink-0">{banner.icon}</span>
        <span>{banner.text}</span>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        {DOC_KINDS.map((k) => {
          const d = docs.get(k);
          return (
            <Card key={k} className="flex flex-col p-5">
              <div className="flex items-start justify-between gap-3">
                <h2 className="text-[15px] font-semibold">{t(DOC_LABEL[k])}</h2>
                {REQUIRED_DOCS.includes(k) ? (d ? <Badge tone="success">{t("Sent")}</Badge> : <Badge tone="warn">{t("Needed")}</Badge>) : <Badge tone="neutral">{t("Optional")}</Badge>}
              </div>
              {d && (
                <p className="mt-2 text-sm text-ink-2">
                  <a href={`/api/v1/merchant/documents/${d.id}`} target="_blank" rel="noopener" className="font-medium text-accent hover:underline">{d.fileName}</a>{" "}
                  <span className="text-muted">· {kb(d.size)} · {dateOnly(d.createdAt)}</span>
                </p>
              )}
              {!locked && (
                <ActionForm action={uploadDocumentAction} className="mt-auto flex flex-wrap items-center gap-2 pt-4">
                  <input type="hidden" name="kind" value={k} />
                  <input type="file" name="file" required accept="application/pdf,image/jpeg,image/png" aria-label={t(DOC_LABEL[k])} className="min-w-0 flex-1 text-sm file:me-3 file:rounded-lg file:border-0 file:bg-paper file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-ink" />
                  <Submit size="sm" variant={d ? "ghost" : "dark"}>{d ? t("Replace") : t("Upload")}</Submit>
                </ActionForm>
              )}
            </Card>
          );
        })}
      </div>
      <Card className="mt-5">
        <CardHeader title={t("Send for review")} hint={t("PDF, JPEG or PNG, 2 MB at most each. Photos must be sharp and show the whole page.")} />
        <ActionForm action={submitKycAction} className="flex flex-wrap items-center gap-3 p-5">
          <Submit disabled={locked || missing.length > 0 || m.kycStatus === "approved"}>{t("Send my papers")}</Submit>
          {missing.length > 0 && !locked && <span className="text-sm text-muted">{t("Still needed: {x}", { x: missing.map((k) => t(DOC_LABEL[k])).join(", ") })}</span>}
          {m.kycStatus === "approved" && <span className="text-sm text-muted">{t("Replace a paper only if it changed; that sends your account back to review.")}</span>}
        </ActionForm>
      </Card>
    </>
  );
}
