import { LayoutGrid } from "lucide-react";
import { EmptyState } from "@/components/a2a/primitives";

export default function AgentsIndex() {
  return (
    <EmptyState icon={LayoutGrid} title="Pick an agent">
      See whether it can be reached, what it can do and how Taskbay talks to it.
    </EmptyState>
  );
}
