import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AgentsIllustration, InboxClearIllustration, NotFoundIllustration, TasksIllustration } from "@/components/illustrations/empty-illustrations";

describe("empty-state illustrations", () => {
  it("are decorative and hidden from assistive technology", () => {
    for (const Illustration of [InboxClearIllustration, AgentsIllustration, TasksIllustration, NotFoundIllustration]) {
      const html = renderToStaticMarkup(<Illustration />);
      expect(html).toContain('aria-hidden="true"');
      expect(html).toContain('focusable="false"');
      expect(html).toContain('stroke-width="1.25"');
    }
  });
});
