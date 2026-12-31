"use client"; // Error boundaries must be client components.

import { useEffect } from "react";
import "@/styles/globals.css";
import { ThemeProvider } from "@/components/theme/theme-provider";
import { ThemeScript } from "@/components/theme/theme-script";
import { Button } from "@/components/ui/button";

/** Replaces the whole document when the console itself fails to render, so it brings its own styles and uses nothing else of the shell. */
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => { console.error(error); }, [error]);
  return (
    <html lang="en" className="h-full antialiased" style={{ fontFamily: "ui-sans-serif, system-ui, sans-serif" }} suppressHydrationWarning>
      <head>
        <title>Something went wrong · Agent Taskbay</title>
        <ThemeScript />
      </head>
      <body className="flex min-h-full flex-col">
        {/* The script sets the theme before a server-rendered page paints; the provider sets it when the error happens later. */}
        <ThemeProvider>
          <main className="flex flex-1 flex-col items-center justify-center gap-5 p-6 text-center">
            <div role="alert" className="max-w-sm space-y-1.5">
              <h1 className="text-lg font-semibold">Agent Taskbay stopped working</h1>
              <p className="text-sm text-muted-foreground">Your tasks and approvals are safe on the server. Try again, and if it keeps happening, tell your administrator.</p>
            </div>
            <Button onClick={() => retry()}>Try again</Button>
          </main>
        </ThemeProvider>
      </body>
    </html>
  );
}
