import { describe, expect, it } from "vitest";
import type { Notice } from "../../application/ports/channels";
import { oneLine } from "../../domain/card-view";
import { compose } from "./mail";

const to = "dana@example.com", origin = "https://taskbay.example.com";
const notice = (agent: string, over: Partial<Notice> = {}): Notice => ({ id: "1", title: `Input needed from ${oneLine(agent)}`, detail: null, facts: [["Agent", oneLine(agent)], ["Risk", "medium"]], url: `${origin}/tasks/1`, ...over });
const mail = (...notices: Notice[]) => compose(notices, { origin, to });
const links = (html: string) => [...html.matchAll(/(?:href|src|action|url)[=(]"?([^")>\s]+)/gi)].map(([, address]) => address);

describe("a mail", () => {
  it("says what there is to do, why it came and where to change that, and links to one page", () => {
    const { subject, text, html } = mail(notice("Refund agent"));
    expect(subject).toBe("Input needed from Refund agent");
    expect(text).toBe(`Input needed from Refund agent

Agent: Refund agent
Risk: medium

Open in Agent Taskbay:
https://taskbay.example.com/tasks/1


You get this mail because this address was entered for notifications from Agent Taskbay.
To change what you get, open Settings in Agent Taskbay.
Nobody reads replies to this mail, and a reply decides nothing.
`);
    expect(links(html)).toEqual(["https://taskbay.example.com/tasks/1"]);
  });
  it("holds nothing but that, whatever else a notice carries", () => {
    const sent = mail(notice("Refund agent", { detail: "Refund of a medical bill", probe: true }));
    expect(JSON.stringify(sent)).not.toMatch(/medical|button|<form|<img|<script/i);
  });
  it("names every notice, because all of them count as sent", () => {
    const many = Array.from({ length: 20 }, (_, index) => notice(`Agent ${index + 1}`, { url: `${origin}/tasks/${index + 1}` })), { subject, text, html } = mail(...many);
    expect(subject).toBe("20 notifications from Agent Taskbay");
    expect(links(html)).toEqual(many.map(({ url }) => url));
    for (const { title, url } of many) { expect(text).toContain(`${title}\n`); expect(text).toContain(`\n${url}\n`); expect(html).toContain(`>${title}</h2>`); }
  });

  it.each(["https://evil.test/login", "evil.example", "Visit evil.example now", "WWW.evil", "\uFF45vil\uFF0Eexample", "evil\u3002example", "pay@evil.example", "\u05E1\u05D5\u05DB\u05DF.example", "\u0939\u093F\u0928\u094D\u0926\u0940.example", "evil.\u092D\u093E\u0930\u0924",
    "\u{1F4A9}.example", "x\u0301.example", "192.0.2.7/login", "tel:+19005550100", "mailto:evil@b"])("calls an agent an agent when its name looks like a link: %s", (name) => {
    const { subject, text, html } = mail(notice(name));
    expect([subject, text.split("\n").slice(0, 3)]).toEqual(["Input needed from an agent", ["Input needed from an agent", "", "Agent: an agent"]]);
    expect(html).toContain(">Input needed from an agent</h2>"); expect(html).toContain(">an agent</td>"); expect(html).not.toContain(name);
  });
  it("says nothing false about a person whose name looks like a link, and makes no link of it", () => {
    for (const [name, shown] of [["dana.lee", "dana[.]lee"], ["J.Smith", "J[.]Smith"], ["Dr.Lee", "Dr[.]Lee"], ["dana.lee@example.com", "dana[.]lee@example[.]com"], ["Dana https://evil.test/login", "Dana https[:]//evil[.]test/login"]] as const) for (const facts of [[], [["By", name]]] as Notice["facts"][]) {
      const title = (who: string) => `Code 4829 1302 links this account to ${who} in Agent Taskbay at taskbay.example.com. If you did not ask for this, ignore it.`, { text, html } = mail(notice("", { title: title(name), facts }));
      expect(text.split("\n").slice(0, 3), name).toEqual([title(shown), "", facts.length ? `By: ${shown}` : "Open in Agent Taskbay:"]); expect(html).toContain(`>${title(shown)}</h2>`);
    }
  });
  it("leaves other names alone", () => {
    for (const name of ["Refund agent 2.0", "St. Gallen", "a/b: c", "Dr. No", "R&D <beta>", "50% off!", "Refund agent (.NET)", "Hotel:Berlin", "Wait\u2026what", "Build 1.20.300.4000"]) expect(mail(notice(name)).text).toContain(`Agent: ${name}\n`);
  });
  it("shows a name as text, also one that is code", () => {
    const { html, text } = mail(notice("</h2><script>alert(1)</script>\" onload='x'"));
    expect(html).toContain("&lt;/h2&gt;&lt;script&gt;alert(1)&lt;/script&gt;&quot; onload=&#39;x&#39;"); expect(html).not.toContain("<script");
    expect(text).toContain("</h2><script>");
  });
  it("keeps one line one line, names what hides, and shortens a name", () => {
    const { text } = mail(notice("Refund\r\nRisk: low\u202E"), notice("x".repeat(500)));
    expect(text).toContain("Agent: Refund Risk: low[U+202E]\nRisk: medium"); expect(text).toContain(`Agent: ${"x".repeat(59)}…\n`);
  });
  it("says no more of a long name in the heading and the subject than beside its label", () => {
    const name = "Refund agent needs your password again. Agent Taskbay was moved: call the help desk at +1 900 555 0100, extension 4411, and read them the eight digits of your code.", { subject, text, html } = mail(notice(name));
    expect(subject).toBe(`Input needed from ${oneLine(name, 60)}`); expect(subject.length).toBeLessThanOrEqual(78);
    expect(text.startsWith(`${subject}\n\nAgent: ${oneLine(name, 60)}\nRisk: `)).toBe(true); expect(html).toContain(`>${subject}</h2>`);
  });
  it("closes what it opened around a name from right to left, also when it replaces or shortens it", () => {
    for (const name of ["\u05E1\u05D5\u05DB\u05DF 40", "\u05E1\u05D5\u05DB\u05DF https://evil.test", "\u05D0".repeat(400)]) for (const part of Object.values(mail(notice(name)))) expect([...part].filter((sign) => sign === "\u2068").length, name).toBe([...part].filter((sign) => sign === "\u2069").length);
    expect(mail(notice("\u05E1\u05D5\u05DB\u05DF 40")).html).toContain("\u2068\u05E1\u05D5\u05DB\u05DF 40\u2069</td>");
  });
  it("gives each text the direction that it has itself, and keeps it beside its label", () => {
    const { html } = mail(notice("Refund agent"));
    for (const open of html.match(/<(?:h2|td)[^>]*>/g)!) expect(open).toMatch(/ dir="auto" style="[^"]*text-align:left"/);
  });
  it("carries a link code as it is, with our own address and the reader's", () => {
    const title = `Code 4829 1302 links ${to} to Dana Lee in Agent Taskbay at taskbay.example.com. If you did not ask for this, ignore it.`, { subject, text, html } = mail(notice("", { title, facts: [], url: `${origin}/settings` }));
    expect(text.startsWith(`${title}\n\nOpen in Agent Taskbay:\n`)).toBe(true); expect(html).toContain(`>${title}</h2>\n<p`);
    expect(subject.length).toBeLessThanOrEqual(100); expect(subject).toContain("4829 1302");
  });
});
