import Link from "next/link";
import { Compass } from "lucide-react";
import { EmptyState } from "@/components/a2a/primitives";
import { NotFoundIllustration } from "@/components/illustrations/empty-illustrations";
import { buttonVariants } from "@/components/ui/button";

export default function NotFound() {
  return (
    <EmptyState
      icon={Compass}
      illustration={<NotFoundIllustration />}
      title="This page isn't here"
      screenTitle="Page not found"
      heading="h1"
      className="min-h-[60vh]"
      action={
        <div className="flex flex-wrap justify-center gap-2">
          <Link href="/" className={buttonVariants()}>Go to Home</Link>
          <Link href="/tasks" className={buttonVariants({ variant: "outline" })}>Open Work</Link>
        </div>
      }
    >
      The link may be old, or the address has a typo.
    </EmptyState>
  );
}
