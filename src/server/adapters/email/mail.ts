import { oneLine } from "../../domain/card-view";
import type { Notice } from "../../application/ports/channels";

const HTML: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = (text: string) => text.replace(/[&<>"']/g, (sign) => HTML[sign]!);

const TITLE = 300, SUBJECT = 100, VALUE = 60;
/**
 * What a mail program may turn into a link: an address, a number to call, four numbers with dots, or a name with a dot in it. The sign before that
 * dot may be anything but punctuation, which leaves "(.NET)" alone.
 */
const LINK = /:\/\/|www\.|(?<!\p{L})(?:tel|sms|mailto):\S|(?<![\d.])\d{1,3}(?:\.\d{1,3}){3}(?!\.?\d)|[^\s\p{P}]\.\p{L}[\p{L}\p{M}]/iu;
/** As a mail program reads it. "。" counts as a dot there. */
const read = (text: string) => text.normalize("NFKC").replaceAll("\u3002", ".");
/** Still says the same to a person, and is no link any more: "dana[.]lee". */
const apart = (word: string) => read(word).replace(/[.:](?=\S)/g, "[$&]");
const WORD = /[^\s\u2068\u2069]+/gu;

const FOOTER = ["You get this mail because this address was entered for notifications from Agent Taskbay.", "To change what you get, open Settings in Agent Taskbay.", "Nobody reads replies to this mail, and a reply decides nothing."];
const OPEN = "Open in Agent Taskbay:";

/**
 * One mail for all these notices, in our words and with nothing but what they say about the agent. Every one is in it, with its own link, because
 * all of them count as sent. `detail` never is: text from an agent or a person does not leave by mail.
 */
export function compose(notices: readonly Notice[], { origin, to }: { origin: string; to: string }): { subject: string; text: string; html: string } {
  const { host } = new URL(origin), ours = new Set([origin, host, to]);
  /** A name that looks like a link would be one in most mail programs. Our own address and the reader's may stand there. */
  const links = (text: string) => LINK.test(read(text)) && !ours.has(text.replace(/[.,;:!?)]+$/, ""));
  const safe = (line: string) => line.replace(WORD, (word) => links(word) ? apart(word) : word);
  const items = notices.map(({ title, facts, url }) => {
    const shown = facts.map(([label, value]) => { const line = oneLine(value, VALUE); return [label, label === "Agent" && links(line) ? "an agent" : safe(line)] as const; });
    // A name that stands in a fact reads the same in the title. In full it could say there whatever it likes, as if we had said it.
    const ourTitle = facts.reduce((text, [, value], index) => text.replaceAll(value, () => shown[index]![1]), title);
    return { title: safe(oneLine(ourTitle, TITLE)), facts: shown, url };
  });
  const subject = items.length === 1 ? oneLine(items[0]!.title, SUBJECT) : `${items.length} notifications from Agent Taskbay`;
  const text = [...items.map(({ title, facts, url }) => [title, "", ...facts.map(([label, value]) => `${label}: ${value}`), ...(facts.length ? [""] : []), OPEN, url].join("\n")), FOOTER.join("\n")].join("\n\n\n");
  // Every text stands in an element of its own, which takes its direction from it, and stays beside its label. Styles are inline, because mail programs drop the others.
  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escape(subject)}</title></head>
<body style="margin:0;padding:24px;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5;color:#1a1a1a;background-color:#ffffff;overflow-wrap:anywhere">
${items.map(({ title, facts, url }) => `<h2 dir="auto" style="margin:0 0 8px;font-size:18px;text-align:left">${escape(title)}</h2>
${facts.length ? `<table cellpadding="0" cellspacing="0" style="margin:0 0 12px;font-size:16px">
${facts.map(([label, value]) => `<tr><th scope="row" align="left" valign="top" style="padding:2px 16px 2px 0;font-weight:normal;color:#555555">${escape(label)}</th><td dir="auto" style="padding:2px 0;text-align:left">${escape(value)}</td></tr>`).join("\n")}
</table>
` : ""}<p style="margin:0 0 32px">${OPEN}<br><a href="${escape(url)}" style="color:#0b57d0">${escape(url)}</a></p>`).join("\n")}
<p style="margin:0;font-size:14px;color:#555555">${FOOTER.join("<br>")}</p>
</body>
</html>
`;
  return { subject, text: `${text}\n`, html };
}
