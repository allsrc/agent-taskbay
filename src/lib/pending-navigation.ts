/** Where the last navigation that began in this tab leads. */
let destination: string | undefined;

const withoutHash = (address: string) => address.split("#")[0];

/** `src/instrumentation-client.ts` hands this to Next.js, which calls it as a navigation begins. */
export function navigationStarted(address: string) {
  destination = new URL(address, window.location.href).href;
}

/**
 * True while another screen is on its way and this one is still shown. Changing the address then, with
 * `history.replaceState`, makes Next.js drop that navigation, and the person stays where they were.
 */
export const isNavigating = () => destination !== undefined && withoutHash(destination) !== withoutHash(window.location.href);
