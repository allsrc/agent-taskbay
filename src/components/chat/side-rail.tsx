"use client";

import { PanelRightClose } from "lucide-react";
import { OptionsPanel, type OptionsPanelProps } from "@/components/chat/options-panel";
import { SequencePanel, type WireEntry } from "@/components/chat/wire-panel";
import { useIsWide } from "@/hooks/use-media-query";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export type RailTab = "sequence" | "options";

function RailBody({
  tab,
  onTab,
  entries,
  agentName,
  options,
  onClose,
}: {
  tab: RailTab;
  onTab: (tab: RailTab) => void;
  entries: WireEntry[];
  agentName: string;
  options: OptionsPanelProps;
  onClose?: () => void;
}) {
  return (
    <Tabs value={tab} onValueChange={(next) => onTab(next as RailTab)} className="min-h-0 flex-1 gap-0">
      <div className="border-border flex shrink-0 items-center gap-1 border-b px-3 py-2">
        <TabsList aria-label="Request details">
          <TabsTrigger value="sequence" className="px-2.5">
            Sequence{entries.length > 0 && <span className="text-muted-foreground font-mono text-xs">{entries.length}</span>}
          </TabsTrigger>
          <TabsTrigger value="options" className="px-2.5">Options</TabsTrigger>
        </TabsList>
        {onClose && <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Hide panel" className="text-muted-foreground ml-auto"><PanelRightClose /></Button>}
      </div>
      <TabsContent value="sequence" className="focus-visible:ring-ring/50 relative min-h-0 overflow-auto p-4 focus-visible:ring-3 focus-visible:ring-inset"><SequencePanel entries={entries} agentName={agentName} /></TabsContent>
      <TabsContent value="options" className="focus-visible:ring-ring/50 relative min-h-0 overflow-auto p-4 focus-visible:ring-3 focus-visible:ring-inset"><OptionsPanel {...options} /></TabsContent>
    </Tabs>
  );
}

/**
 * Desktop: a rail on the right of the chat, using the width the message column doesn't need.
 * Smaller screens: the same content in a sheet.
 */
export function SideRail({
  open,
  onOpenChange,
  ...body
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tab: RailTab;
  onTab: (tab: RailTab) => void;
  entries: WireEntry[];
  agentName: string;
  options: OptionsPanelProps;
}) {
  const wide = useIsWide();
  if (wide) {
    if (!open) return null;
    return (
      <aside className="bg-card border-border hidden min-h-0 w-[400px] shrink-0 flex-col border-l lg:flex xl:w-[440px]" aria-label="Request details">
        <RailBody {...body} onClose={() => onOpenChange(false)} />
      </aside>
    );
  }
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="bg-card flex w-full flex-col gap-0 p-0 sm:max-w-md">
        <SheetTitle className="sr-only">Request details</SheetTitle>
        <SheetDescription className="sr-only">The A2A message sequence and per-request options.</SheetDescription>
        <RailBody {...body} />
      </SheetContent>
    </Sheet>
  );
}
