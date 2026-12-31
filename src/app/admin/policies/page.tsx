"use client";

import { Page } from "@/components/console/page";
import { WhenLoaded } from "@/components/admin/admin-status";
import { EscalationSettings } from "@/components/escalation-settings";

export default function PoliciesPage() {
  return (
    <Page title="Policies" description="Where overdue work goes.">
      <WhenLoaded>{(view) => <div className="max-w-3xl"><EscalationSettings memberships={view.memberships} /></div>}</WhenLoaded>
    </Page>
  );
}
