"use client";

import { Banknote, ChartColumn, Rows3, Building2, FileClock, LifeBuoy, Plug, Map as MapIcon, MessageSquareText, Settings, Upload, LayoutDashboard, Network, Package, PlusCircle, Route, ScanLine, Send, Store, Tags, Truck, UserCog, Users, Wallet, ShieldAlert } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useT } from "./i18n-client";

const ICONS = { dashboard: LayoutDashboard, package: Package, send: Send, users: Users, store: Store, network: Network, tags: Tags, banknote: Banknote, scan: ScanLine, plus: PlusCircle, wallet: Wallet, building: Building2, truck: Truck, team: UserCog, route: Route, upload: Upload, sms: MessageSquareText, audit: FileClock, map: MapIcon, claims: LifeBuoy, settings: Settings, plug: Plug, chart: ChartColumn, lanes: Rows3, shield: ShieldAlert };

export type NavItem = { href: string; label: string; icon: keyof typeof ICONS; exact?: boolean };

export function NavLinks({ items }: { items: NavItem[] }) {
  const path = usePathname();
  const t = useT();
  // Only the most specific matching item is active, so "Orders" is not lit on "New order".
  const best = items
    .filter((it) => path === it.href || (!it.exact && path.startsWith(`${it.href}/`)))
    .sort((a, b) => b.href.length - a.href.length)[0];
  return (
    <ul className="flex gap-1 overflow-x-auto px-3 pb-3 [scrollbar-width:none] lg:flex-col lg:overflow-visible lg:pb-0">
      {items.map((it) => {
        const Icon = ICONS[it.icon];
        const active = it === best;
        return (
          <li key={it.href} className="shrink-0">
            <Link
              href={it.href}
              aria-current={active ? "page" : undefined}
              className={`flex items-center gap-2.5 whitespace-nowrap rounded-xl px-3 py-2 text-sm transition-colors ${
                active ? "bg-white/10 font-medium text-white" : "text-white/60 hover:bg-white/5 hover:text-white"
              }`}
            >
              <Icon size={17} className={active ? "text-accent" : ""} />
              {t(it.label)}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
