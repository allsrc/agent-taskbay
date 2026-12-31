import { Container } from "@/components/patterns/layout";
import { CardSkeleton } from "@/components/patterns/collections";
import { Skeleton } from "@/components/ui/skeleton";

/** Stands in while a screen is on its way. It fades in after a moment, so a fast one does not flash. */
export default function Loading() {
  return (
    <div role="status" aria-label="Loading" className="flex flex-1 flex-col animate-in fade-in delay-200 duration-200 fill-mode-both">
      <Container className="space-y-6 py-6 md:py-8">
        <div className="space-y-2.5">
          <Skeleton className="h-7 w-40" />
          <Skeleton className="h-4 w-full max-w-md" />
        </div>
        <CardSkeleton />
        <CardSkeleton />
      </Container>
    </div>
  );
}
