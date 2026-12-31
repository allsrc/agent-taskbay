"use client"; // Error boundaries must be client components.

import { useEffect } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { RotateCw, TriangleAlert } from "lucide-react";
import { EmptyState } from "@/components/a2a/primitives";
import { ScreenTitle } from "@/components/navigation/screen-title";
import { Button, buttonVariants } from "@/components/ui/button";

/** Shown inside the console when a screen fails to render. The sidebar keeps working. */
export default function ScreenError({ error, retry }: { error: unknown; retry: () => void }) {
  const path = usePathname();
  useEffect(() => { console.error(error); }, [error]);
  // Next.js gives an error from the server a digest that also stands in the server log. Its message is never shown.
  const digest = error instanceof Error && "digest" in error ? String(error.digest) : undefined;
  return (
    <div role="alert" className="flex flex-1 flex-col">
      <ScreenTitle title="Something went wrong" />
      <EmptyState
        icon={TriangleAlert}
        title="This screen stopped working"
        heading="h1"
        className="min-h-[60vh]"
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <Button onClick={() => retry()}><RotateCw /> Try again</Button>
            {/* Next.js keeps showing the error until the path changes, so on Home this link would do nothing. */}
            {path !== "/inbox" && <Link href="/" className={buttonVariants({ variant: "outline" })}>Go to Home</Link>}
          </div>
        }
      >
        Your tasks and approvals are safe on the server. Try again, and if it keeps happening, tell your administrator.
        {digest && <span className="mt-2 block">Reference for the server log: <span className="font-mono break-all">{digest}</span></span>}
      </EmptyState>
    </div>
  );
}
