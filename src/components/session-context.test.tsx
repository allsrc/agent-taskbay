import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { SessionProvider, useSession } from "./session-context";

const Who = () => { const { userId, displayName, role } = useSession(); return <p id={userId}>{displayName}, {role}</p>; };

it("gives the signed-in person to the screens below it", () => {
  expect(renderToStaticMarkup(<SessionProvider session={{ userId: "asha", displayName: "Asha", role: "viewer", development: false }}><Who /></SessionProvider>)).toBe('<p id="asha">Asha, viewer</p>');
});
it("fails loudly without a provider instead of guessing a role", () => { expect(() => renderToStaticMarkup(<Who />)).toThrow("SessionProvider"); });
