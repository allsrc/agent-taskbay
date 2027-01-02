"use client";

import Link from "next/link";
import { ShieldCheck } from "lucide-react";
import { EmptyState } from "@/components/a2a/primitives";
import { AdminDataProvider } from "@/components/admin/admin-data";
import { AdminNav } from "@/components/admin/admin-nav";
import { useSession } from "@/components/session-context";
import { buttonVariants } from "@/components/ui/button";

/** Organization administration: people, teams, agent access, oversight, notifications. Every API behind it enforces the role too. */
export default function AdminLayout({ children }: { children: React.ReactNode }) {
  if (useSession().role !== "admin") {
    return (
      <EmptyState icon={ShieldCheck} heading="h1" title="Administrators only" action={<Link href="/inbox" className={buttonVariants({ variant: "outline" })}>Go to Home</Link>}>
        Managing people, teams and agent access is limited to administrators.
      </EmptyState>
    );
  }
  return (
    <AdminDataProvider>
      <div className="flex flex-1 flex-col md:min-h-0 md:flex-row">
        <AdminNav />
        <div className="flex min-w-0 flex-1 flex-col md:min-h-0">{children}</div>
      </div>
    </AdminDataProvider>
  );
}
