// Drives the Keycloak login page the way a browser does: cookies, redirects and the form POST. No browser needed.
const entities = { "&amp;": "&", "&#x3D;": "=", "&#61;": "=", "&quot;": '"', "&#39;": "'" };
const decode = (value) => value.replace(/&(?:amp|quot|#39|#61|#x3D);/g, (found) => entities[found]);

export class Browser {
  constructor() { this.cookies = new Map(); }
  async open(url, init = {}) {
    const response = await fetch(url, { ...init, redirect: "manual",
      headers: { ...init.headers, ...(this.cookies.size ? { cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ") } : {}) } });
    for (const line of response.headers.getSetCookie()) {
      const [pair, ...attributes] = line.split(";"); const at = pair.indexOf("="); const name = pair.slice(0, at).trim(), value = pair.slice(at + 1);
      const gone = !value || attributes.some((a) => /^\s*max-age=0\s*$/i.test(a) || (/^\s*expires=/i.test(a) && Date.parse(a.split("=")[1]) <= Date.now()));
      if (gone) this.cookies.delete(name); else this.cookies.set(name, value);
    }
    return response;
  }
}

/** Follows the provider from an authorize URL to the console callback. Returns { callback, prompted, page }. */
export async function signInAt(browser, authorizeUrl, consoleOrigin, credentials) {
  let response = await browser.open(authorizeUrl), current = String(authorizeUrl), prompted = false;
  for (let step = 0; step < 10; step++) {
    if (response.status >= 300 && response.status < 400) {
      const next = new URL(response.headers.get("location"), current);
      if (next.origin === consoleOrigin) return { callback: next, prompted };
      if (next.origin !== new URL(authorizeUrl).origin) throw new Error(`Unexpected redirect to ${next.origin}`);
      current = next.href; response = await browser.open(current); continue;
    }
    const page = await response.text();
    const form = /<form\b[^>]*\bid="kc-form-login"[^>]*>/.exec(page)?.[0];
    if (!form || prompted || !credentials) return { page, status: response.status, prompted };
    prompted = true;
    current = new URL(decode(/\baction="([^"]+)"/.exec(form)[1]), current).href;
    response = await browser.open(current, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ ...credentials, credentialId: "" }) });
  }
  throw new Error("Too many redirects at the provider.");
}
