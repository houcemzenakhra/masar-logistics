import { eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { PrintButton } from "@/components/print-button";
import { Logo } from "@/components/ui";
import { dateOnly, money } from "@/lib/format";
import { initLocale, t } from "@/lib/i18n";
import { requireStaff } from "@/lib/session";
import { getDb } from "@/server/db";
import { hubs, users } from "@/server/schema";
import { courierEarnings, getCompany } from "@/server/services/money";

export const metadata = { title: "Pay slip" };

/** A courier's month on one printable page: what was paid for, the rates, deductions, total. */
export default async function PaySlip({ params, searchParams }: { params: Promise<{ courierId: string }>; searchParams: Promise<{ month?: string }> }) {
  await initLocale();
  await requireStaff("finance");
  const { courierId } = await params;
  const month = (await searchParams).month ?? "";
  if (!/^\d{4}-\d{2}$/.test(month)) notFound();
  const db = await getDb();
  const [u] = await db.select({ name: users.name, phone: users.phone, role: users.role, hub: hubs.name }).from(users).leftJoin(hubs, eq(users.hubId, hubs.id)).where(eq(users.id, courierId));
  if (!u || u.role !== "courier") notFound();
  const [e, c] = await Promise.all([courierEarnings(db, courierId, month), getCompany(db)]);
  const s = e.sheet;
  const r = e.rates;
  const line = (label: string, qty: string, amount: number, strong = false, minus = false) => (
    <tr className="border-b border-line">
      <td className={`py-2.5 ${strong ? "font-semibold" : ""}`}>{label}</td>
      <td className="tnum py-2.5 text-end text-ink-2">{qty}</td>
      <td className={`tnum py-2.5 text-end ${strong ? "font-semibold" : ""} ${minus && amount ? "text-danger" : ""}`}><span className="ltr">{minus && amount ? "−" : ""}{money(amount)}</span> {t("DZD")}</td>
    </tr>
  );
  return (
    <main className="mx-auto max-w-3xl p-4 sm:p-8">
      <div className="no-print mb-4 flex justify-end"><PrintButton /></div>
      <article className="rounded-2xl bg-white p-6 text-[14px] ring-1 ring-line sm:p-10 print:ring-0">
        <header className="flex flex-wrap items-start justify-between gap-6">
          <div>
            <Logo />
            <p className="mt-3 font-medium">{c.legalName}</p>
            {c.address && <p className="text-ink-2">{c.address}</p>}
          </div>
          <div className="text-end">
            <h1 className="text-xl font-semibold">{t("Pay slip")}</h1>
            <p className="mt-1 text-ink-2">{t("Month: {m}", { m: month })}</p>
            <p className="mt-1 text-[13px]">{s.paid ? t("Paid on {d}", { d: dateOnly(s.paidAt!) }) : t("Not paid yet: figures so far")}</p>
          </div>
        </header>
        <section className="mt-8 rounded-xl bg-paper p-4">
          <p className="text-[12px] text-muted">{t("Courier")}</p>
          <p className="font-medium">{u.name}</p>
          <p className="ltr text-ink-2">{u.phone}</p>
          {u.hub && <p className="text-[13px] text-muted">{t(u.hub)}</p>}
        </section>
        <table className="mt-8 w-full">
          <thead>
            <tr className="border-b border-line text-[12px] text-muted"><th className="pb-2 text-start font-normal">{t("Item")}</th><th className="pb-2 text-end font-normal">{t("Count")}</th><th className="pb-2 text-end font-normal">{t("Amount")}</th></tr>
          </thead>
          <tbody>
            {line(t("Deliveries × {x} DZD", { x: money(r.perDelivery) }), String(s.deliveries), s.deliveries * r.perDelivery)}
            {line(t("Pickups × {x} DZD", { x: money(r.perPickup) }), String(s.pickups), s.pickups * r.perPickup)}
            {s.far.highlands > 0 && line(t("Highlands extra × {x} DZD", { x: money(r.extraHighlands) }), String(s.far.highlands), s.far.highlands * r.extraHighlands)}
            {s.far.south > 0 && line(t("South extra × {x} DZD", { x: money(r.extraSouth) }), String(s.far.south), s.far.south * r.extraSouth)}
            {line(s.success == null ? t("Success bonus") : t("Success bonus ({x}% delivered, from {y}%)", { x: s.success, y: r.bonusThreshold }), "", s.bonus)}
            {line(t("Cash shortfalls taken from pay"), "", s.deductions, false, true)}
            {line(t("Total to pay"), "", s.total, true)}
          </tbody>
        </table>
        <p className="mt-6 text-[12px] text-muted">{t("Failed attempts this month: {n}.", { n: s.failed })}</p>
        <footer className="mt-10 grid grid-cols-2 gap-8 text-[12px] text-muted">
          <div className="border-t border-line pt-2">{t("For the company")}</div>
          <div className="border-t border-line pt-2">{t("Courier's signature")}</div>
        </footer>
      </article>
    </main>
  );
}
