import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { SessionProvider, useSession } from "./session-context";

const Who = () => { const { displayName, role } = useSession(); return <p>{displayName}, {role}</p>; };

it("gives the signed-in person to the screens below it", () => {
  expect(renderToStaticMarkup(<SessionProvider session={{ displayName: "Asha", role: "viewer", development: false }}><Who /></SessionProvider>)).toContain("Asha");
});
it("fails loudly without a provider instead of guessing a role", () => { expect(() => renderToStaticMarkup(<Who />)).toThrow("SessionProvider"); });
