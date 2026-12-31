import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AgentNicknameCard } from "./agent-nickname-card";

const render = (props: Partial<Parameters<typeof AgentNicknameCard>[0]> = {}) =>
  renderToStaticMarkup(<AgentNicknameCard agentId="a" onChanged={() => undefined} {...props} />);

// No browser test environment exists, so these check the rendered states; the settings route is covered by the database and HTTP suites.
describe("AgentNicknameCard", () => {
  it("gives an administrator a named field, prefilled, and a way to clear it", () => {
    const html = render({ nickname: "Support (ADK)", cardName: "Support" });
    expect(html).toContain('aria-label="Nickname"');
    expect(html).toContain('value="Support (ADK)"');
    expect(html).toContain("Clear");
    expect(html).toContain("The agent calls itself");
  });

  it("shows the agent's own name as text, and nothing to clear before there is a nickname", () => {
    const html = render({ cardName: "<b>x</b>" });
    expect(html).not.toContain("<b>x</b>");
    expect(html).not.toContain("Clear");
  });
});
