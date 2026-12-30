import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { agentBadge } from "@/shared/agent-card";

const css = readFileSync("src/styles/globals.css", "utf8").replaceAll("\r\n", "\n");
type Rgb = number[];

function tokens(selector: string): Record<string, string> {
  const start = css.indexOf(selector);
  if (start < 0) throw new Error(`No ${selector} block`);
  return Object.fromEntries([...css.slice(start, css.indexOf("\n}", start)).matchAll(/--([\w-]+):\s*([^;]+);/g)].map((match) => [match[1], match[2].trim()]));
}
const light = tokens(":root,\n");
const themes = { light, dark: { ...light, ...tokens("\n.dark {") } };

/** OKLCH to sRGB (0 to 1), clipped like a browser does for a color outside the gamut. */
function rgb(l: number, c: number, h: number): Rgb {
  const a = c * Math.cos((h * Math.PI) / 180), b = c * Math.sin((h * Math.PI) / 180);
  const x = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3, y = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3, z = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * x - 3.3077115913 * y + 0.2309699292 * z, -1.2684380046 * x + 2.6097574011 * y - 0.3413193965 * z, -0.0041960863 * x - 0.7034186147 * y + 1.707614701 * z]
    .map((value) => Math.min(1, Math.max(0, value))).map((value) => (value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055));
}
function color(theme: Record<string, string>, value: string): Rgb {
  const resolved = value.replaceAll(/var\(--([\w-]+)\)/g, (_, name: string) => theme[name]);
  if (resolved !== value) return color(theme, resolved);
  const match = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)/.exec(value);
  if (!match) throw new Error(`Not an oklch color: ${value}`);
  return rgb(Number(match[1]), Number(match[2]), Number(match[3]));
}
const tint = (top: Rgb, under: Rgb, share: number) => top.map((value, index) => value * share + under[index] * (1 - share));
const luminance = (value: Rgb) => value.map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4)).reduce((sum, part, index) => sum + part * [0.2126, 0.7152, 0.0722][index], 0);
function contrast(a: Rgb, b: Rgb) {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

const SURFACES = ["background", "card", "sunken", "muted", "accent", "popover", "sidebar", "sidebar-accent"];
const STATUS = ["success", "warning", "danger", "info"];

describe.each(Object.entries(themes))("text contrast in the %s theme", (_name, theme) => {
  const token = (name: string) => color(theme, theme[name]);

  it.each(["foreground", "muted-foreground", "subtle-foreground", "brand-text", ...STATUS])("%s reads on every surface", (name) => {
    for (const surface of SURFACES) expect(contrast(token(name), token(surface)), `on ${surface}`).toBeGreaterThanOrEqual(4.5);
  });
  it.each(STATUS)("%s reads on its own tint", (name) => {
    for (const surface of ["background", "card"]) expect(contrast(token(name), tint(token(name), token(surface), 0.1)), `on ${surface}`).toBeGreaterThanOrEqual(4.5);
  });
  it("reads on a filled badge", () => {
    expect(contrast(token("brand-foreground"), token("brand-strong"))).toBeGreaterThanOrEqual(4.5);
  });
  it("reads on every agent avatar", () => {
    const colors = new Set(Array.from({ length: 200 }, (_unused, index) => agentBadge("Agent", `agent-${index}`).color));
    expect(colors.size).toBe(6);
    for (const value of colors) for (const surface of ["background", "card", "accent", "sidebar"])
      expect(contrast(color(theme, value), tint(color(theme, value), token(surface), 0.16)), `${value} on ${surface}`).toBeGreaterThanOrEqual(4.5);
  });
});
