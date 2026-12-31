"use client";

import { Page } from "@/components/console/page";
import { EscalationSettings } from "@/components/escalation-settings";

export default function PoliciesPage() {
  return <Page title="Policies" description="Where overdue work goes."><div className="max-w-3xl"><EscalationSettings /></div></Page>;
}
