import { expect, it } from "vitest";
import { identityProviderKind, personIdName } from "./identity-provider";

it("recognizes a provider by the exact host of its address", () => {
  for (const host of ["login.microsoftonline.com", "login.microsoftonline.us", "login.partner.microsoftonline.cn"]) {
    expect(identityProviderKind(`https://${host}/11111111-1111-4111-8111-111111111111/v2.0`)).toBe("entra");
    expect(personIdName(`https://${host}/11111111-1111-4111-8111-111111111111/v2.0`)).toBe("Object ID");
  }
  expect(identityProviderKind("https://accounts.google.com")).toBe("google");
  for (const other of [null, "agent-taskbay:development", "not an address", "https://example.okta.com", "https://login.microsoftonline.com.evil.test/x", "https://idp.test/login.microsoftonline.com"]) {
    expect(identityProviderKind(other)).toBe("other"); expect(personIdName(other)).toBe("Subject");
  }
});
