"use client";

import Link from "next/link";
import type { Route } from "next";
import { usePathname, useRouter } from "next/navigation";
import { BellRing, KeyRound, LayoutDashboard, ScrollText, ShieldCheck, TimerReset, Users, UsersRound, type LucideIcon } from "lucide-react";
import { NativeSelect } from "@/components/ui/native-select";
import { cn } from "@/lib/utils";

interface AdminLink { href: Route; label: string; icon: LucideIcon; exact?: boolean }
interface AdminGroup { label?: string; links: AdminLink[] }

export const ADMIN_GROUPS: AdminGroup[] = [
  { links: [{ href: "/admin" as Route, label: "Overview", icon: LayoutDashboard, exact: true }] },
  { label: "People and access", links: [
    { href: "/admin/people" as Route, label: "People", icon: Users },
    { href: "/admin/teams" as Route, label: "Teams", icon: UsersRound },
    { href: "/admin/access" as Route, label: "Agent access", icon: KeyRound },
  ] },
  { label: "Oversight", links: [
    { href: "/admin/policies" as Route, label: "Policies", icon: TimerReset },
    { href: "/admin/audit" as Route, label: "Audit trail", icon: ScrollText },
  ] },
  { label: "Notifications", links: [{ href: "/admin/channels" as Route, label: "Channels", icon: BellRing }] },
];

/** The entry a path belongs to, so a page below one keeps it marked. */
export const activeAdminLink = (pathname: string) => ADMIN_GROUPS.flatMap((group) => group.links)
  .find((link) => pathname === link.href || (!link.exact && pathname.startsWith(`${link.href}/`)));

/** The navigation of the Admin area: a grouped list beside the page, and one select above it on a phone. */
export function AdminNav() {
  const active = activeAdminLink(usePathname() ?? "");
  const router = useRouter();
  return (
    <>
      <div className="border-b px-4 py-3 sm:px-6 md:hidden">
        <NativeSelect aria-label="Administration page" className="h-10" value={active?.href ?? ""} onChange={(event) => router.push(event.target.value as Route)}>
          {!active && <option value="">Choose a page</option>}
          {ADMIN_GROUPS.map((group) => {
            const options = group.links.map((link) => <option key={link.href} value={link.href}>{link.label}</option>);
            return group.label ? <optgroup key={group.label} label={group.label}>{options}</optgroup> : options;
          })}
        </NativeSelect>
      </div>
      <nav aria-label="Administration" className="relative hidden w-52 shrink-0 flex-col gap-5 overflow-y-auto border-r px-3 py-5 md:flex">
        <p className="flex items-center gap-2 px-2.5 text-sm font-semibold"><ShieldCheck className="size-4 text-muted-foreground" /> Administration</p>
        {ADMIN_GROUPS.map((group) => (
          <div key={group.label ?? "top"} role={group.label ? "group" : undefined} aria-label={group.label}>
            {group.label && <p aria-hidden className="px-2.5 pb-1.5 text-xs text-muted-foreground">{group.label}</p>}
            <ul className="flex flex-col gap-0.5">
              {group.links.map((link) => {
                const on = link === active;
                return (
                  <li key={link.href}>
                    <Link href={link.href} aria-current={on ? "page" : undefined}
                      className={cn("flex h-8 items-center gap-2 rounded-lg px-2.5 text-sm font-medium outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50",
                        on ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground")}>
                      <link.icon className={cn("size-4", on && "text-brand-text")} /> {link.label}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>
    </>
  );
}
