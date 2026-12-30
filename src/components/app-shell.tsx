"use client";

import { useEffect, useState } from "react";
import type { Route } from "next";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Bell, House, LayoutGrid, ListChecks, Plus, ShieldCheck, SlidersHorizontal, UserRound, type LucideIcon } from "lucide-react";
import { Logo } from "@/components/brand/logo";
import { MobileTopBar } from "@/components/navigation/mobile-top-bar";
import { TabBar, type TabBarItem } from "@/components/navigation/tab-bar";
import { ResponsiveDialog } from "@/components/patterns/responsive-dialog";
import { ListGroup, ListItem } from "@/components/patterns/collections";
import { ThemeMenu, ThemeSegmented } from "@/components/theme/theme-toggle";
import { DurableTaskSync } from "@/components/chat/durable-task-sync";
import { useTaskStore } from "@/store/task-store";
import { NOTIFICATIONS_CHANGED, unreadLabel } from "@/lib/notification-view";
import type { InboxPage } from "@/shared/notification-types";
import { useAgentStore } from "@/store/agent-store";
import { useServerResource } from "@/lib/use-server-resource";
import type { InboxPageView } from "@/shared/inbox-types";
import { cn } from "@/lib/utils";
import { buttonVariants } from "@/components/ui/button";
import { IdentityMenu } from "./identity-menu";
import { SessionProvider, type Session } from "./session-context";

interface NavItem {
  href: Route;
  label: string;
  short: string;
  icon: LucideIcon;
  /** Primary destinations sit at the top of the sidebar and on the phone tab bar; the rest sit at the bottom. */
  group: "primary" | "account";
  /** Other paths that belong to this destination, so it stays highlighted on them. */
  also?: string[];
  /** Shown only to administrators; the server enforces access regardless. */
  adminOnly?: boolean;
}

/**
 * Four destinations for four jobs: answer what needs you (Home), start and follow work (Work), connect agents (Agents)
 * and run the organization (Admin). Screens that used to be top-level live inside the destination whose job they serve.
 */
export const NAV: NavItem[] = [
  { href: "/inbox" as Route, label: "Home", short: "Home", icon: House, group: "primary", also: ["/", "/approvals"] },
  { href: "/tasks" as Route, label: "Work", short: "Work", icon: ListChecks, group: "primary", also: ["/chat", "/flows", "/discover"] },
  { href: "/agents" as Route, label: "Agents", short: "Agents", icon: LayoutGrid, group: "primary" },
  { href: "/admin" as Route, label: "Admin", short: "Admin", icon: ShieldCheck, group: "primary", adminOnly: true },
  { href: "/notifications" as Route, label: "Notifications", short: "Alerts", icon: Bell, group: "account" },
  { href: "/settings" as Route, label: "Settings", short: "Settings", icon: SlidersHorizontal, group: "account" },
];

/** The list a detail screen belongs to, so the phone top bar can show a back button. */
export function parentOf(pathname: string): Route | null {
  const [, section, a, b] = pathname.split("/");
  if (section === "inbox" && a && b) return "/inbox" as Route;
  if (section === "approvals" && a) return "/inbox" as Route;
  if (section === "admin" && a) return "/admin" as Route;
  if (section === "chat" || section === "flows" || section === "discover") return "/tasks" as Route;
  if (["tasks", "agents"].includes(section) && a) return `/${section}` as Route;
  return null;
}

const matches = (path: string, prefix: string) => (prefix === "/" ? path === "/" : path === prefix || path.startsWith(`${prefix}/`));

/** The destination a path belongs to, so the sidebar highlights Work on a chat and Home on an approval. */
export function activeNavItem(nav: NavItem[], path: string) {
  return nav.find((item) => [item.href, ...(item.also ?? [])].some((prefix) => matches(path, prefix)));
}

function useActive(nav: NavItem[]) {
  return activeNavItem(nav, usePathname() ?? "/");
}

function CountBadge({ count, label, children }: { count: number; label: string; children: React.ReactNode }) {
  return (
    <span
      className="bg-brand text-brand-foreground ml-auto rounded-full px-1.5 font-mono text-[11px] leading-[18px] font-semibold tabular-nums"
      aria-label={`${count} ${label}`}
    >
      {children}
    </span>
  );
}

export function AppShell({ children, identity }: { children: React.ReactNode;
  identity: Session }) {
  const nav = NAV.filter((item) => !item.adminOnly || identity.role === "admin");
  const active = useActive(nav);
  const [moreOpen, setMoreOpen] = useState(false);
  const unreadResource = useServerResource<InboxPage>("/api/notifications?limit=1&unread=true");
  const unread = unreadResource.data?.unread ?? 0;
  const refreshUnread = unreadResource.refresh;
  // The inbox announces its own read marks so the badge updates at once instead of at the next poll.
  useEffect(() => {
    window.addEventListener(NOTIFICATIONS_CHANGED, refreshUnread);
    return () => window.removeEventListener(NOTIFICATIONS_CHANGED, refreshUnread);
  }, [refreshUnread]);
  const needsYou = useServerResource<InboxPageView>("/api/inbox?view=needs-input&limit=100").data?.items.length ?? 0;
  const taskError = useTaskStore((state) => state.error);
  const agents = useAgentStore((state) => state.agents);
  const refreshAgents = useAgentStore((state) => state.refresh);
  useEffect(() => {
    void refreshAgents();
  }, [refreshAgents]);
  const tenant = agents.find((agent) => agent.view?.tenant)?.view?.tenant ?? "default";

  const badgeFor = (href: string) => (href === "/notifications" ? unread : href === "/inbox" ? needsYou : 0);
  const badgeLabel = (href: string) => (href === "/inbox" ? "items need you" : "unread notifications");
  const primary = nav.filter((item) => item.group === "primary");
  const account = nav.filter((item) => item.group === "account");
  // The phone tab bar holds Home, Work and Agents; "You" opens Admin, notifications, settings, identity and theme.
  const tabItems = primary.filter((item) => !item.adminOnly);
  const youItems = nav.filter((item) => !tabItems.includes(item));
  const tabs: TabBarItem[] = [
    ...tabItems.map((item) => ({ title: item.short, href: item.href, icon: item.icon, badge: badgeFor(item.href) || undefined })),
    { title: "You", icon: UserRound, onSelect: () => setMoreOpen(true), badge: youItems.some((item) => badgeFor(item.href) > 0) ? true : undefined },
  ];
  const link = (item: NavItem) => {
    const on = active?.href === item.href;
    const count = badgeFor(item.href);
    return (
      <Link
        key={item.href}
        href={item.href}
        aria-current={on ? "page" : undefined}
        title={item.label}
        className={cn(
          "relative flex h-9 items-center justify-center gap-2.5 rounded-lg lg:justify-start lg:px-2.5 text-sm font-medium transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
          on ? "bg-sidebar-accent text-sidebar-accent-foreground" : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground",
        )}
      >
        <item.icon className={cn("size-4", on && "text-brand-text")} strokeWidth={on ? 2.25 : 2} />
        <span className="hidden flex-1 truncate lg:block">{item.label}</span>
        {count > 0 && (
          <>
            <span className="bg-brand absolute top-1.5 right-2.5 size-2 rounded-full lg:hidden" aria-hidden />
            <span className="hidden lg:contents">
              <CountBadge count={count} label={badgeLabel(item.href)}>{item.href === "/notifications" ? unreadLabel(count) : count}</CountBadge>
            </span>
          </>
        )}
      </Link>
    );
  };

  return (
    <div className="bg-background text-foreground flex min-h-dvh md:h-dvh md:overflow-hidden">
      <DurableTaskSync />
      <aside className="bg-sidebar border-sidebar-border hidden w-16 shrink-0 flex-col border-r md:flex lg:w-60" data-chrome style={{ viewTransitionName: "side-bar" }}>
        <Link href={"/" as Route} className="flex h-14 items-center justify-center lg:justify-start lg:px-5" aria-label="Agent Taskbay home">
          <Logo className="[&>span:last-child]:hidden lg:[&>span:last-child]:inline" />
        </Link>
        <div className="px-2 pt-1 pb-2 lg:px-3">
          <Link href={"/chat" as Route} title="New chat" className={cn(buttonVariants({ size: "sm" }), "w-full justify-center lg:justify-start")}>
            <Plus /> <span className="hidden lg:inline">New chat</span>
          </Link>
        </div>
        <nav className="flex flex-col gap-0.5 px-2 py-1 lg:px-3" aria-label="Primary">
          {primary.map(link)}
        </nav>
        <div className="flex-1" />
        <nav className="flex flex-col gap-0.5 px-2 pb-2 lg:px-3" aria-label="Your account">
          {account.map(link)}
        </nav>
        <div className="flex flex-col items-center gap-2 border-t border-sidebar-border p-2 lg:hidden">
          <ThemeMenu />
          <IdentityMenu identity={identity} compact />
        </div>
        <div className="hidden space-y-3 border-t border-sidebar-border p-3 lg:block">
          <IdentityMenu identity={identity} />
          <ThemeSegmented className="w-full" />
          <p className="text-muted-foreground truncate px-1 text-[11px]" title={`Tenant ${tenant}`}>
            Tenant {tenant} · v{process.env.NEXT_PUBLIC_APP_VERSION}
          </p>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col pb-[calc(3.75rem+env(safe-area-inset-bottom))] md:min-h-0 md:pb-0">
        <MobileTopBar
          homeHref={"/" as Route}
          parentOf={parentOf}
        />

        <main className="flex min-w-0 flex-1 flex-col md:min-h-0">
          {taskError && (
            <p role="alert" className="border-danger/30 bg-danger/10 text-danger border-b px-4 py-2.5 text-sm">
              {taskError} Retrying server sync…
            </p>
          )}
          <SessionProvider session={identity}>{children}</SessionProvider>
        </main>
      </div>

      <TabBar items={tabs} />
      <ResponsiveDialog open={moreOpen} onOpenChange={setMoreOpen} title="You" description={`Signed in as ${identity.displayName}`}>
        <div className="space-y-4">
          <ListGroup>
            {youItems.map((item) => {
              const count = badgeFor(item.href);
              return (
                <ListItem
                  key={item.href}
                  icon={item.icon}
                  title={item.label}
                  href={item.href}
                  chevron
                  trailing={count > 0 ? <span className="text-brand-text font-mono text-xs font-semibold">{count}</span> : undefined}
                  onClick={() => setMoreOpen(false)}
                />
              );
            })}
          </ListGroup>
          <IdentityMenu identity={identity} />
          <ThemeSegmented size="md" className="w-full" />
        </div>
      </ResponsiveDialog>
    </div>
  );
}
