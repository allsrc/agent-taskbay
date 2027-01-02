"use client";

import type { ReactNode } from "react";
import { Callout } from "@/components/patterns/data-display";
import { Button } from "@/components/ui/button";
import type { ChannelsPageView } from "@/shared/channel-types";
import { useChannels } from "./use-channels";

/** Renders `children` once the channels were read. When a later read fails, what was read stays, with a word about it. */
export function ChannelsLoaded({ children }: { children(loaded: { page: ChannelsPageView } & Pick<ReturnType<typeof useChannels>, "load" | "change">): ReactNode }) {
  const { page, error, load, change } = useChannels();
  return (
    <>
      {error && <Callout tone="danger" className="mb-4 max-w-3xl" action={<Button size="sm" variant="outline" onClick={() => void load()}>Try again</Button>}>{error}</Callout>}
      {page ? children({ page, load, change }) : !error && <p role="status" className="text-sm text-muted-foreground">Loading…</p>}
    </>
  );
}
