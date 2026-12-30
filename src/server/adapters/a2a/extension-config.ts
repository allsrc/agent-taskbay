import { understoodExtensionUris } from "../../../shared/extensions/negotiation";
import { BUILT_IN_SIDEBAND_EXTENSION_URIS } from "../../../shared/extensions/sideband-artifacts";

/** The extensions whose messages Taskbay reads as sideband events: the built-in ones and any in `A2A_SIDEBAND_EXTENSION_URIS`. */
export function sidebandExtensionUris(): string[] {
  const configured = process.env.A2A_SIDEBAND_EXTENSION_URIS ?? process.env.A2A_SIDEBAND_EXTENSION_URI;
  const deploymentUris = configured?.split(",").map((value) => value.trim()).filter(Boolean) ?? [];
  return [...new Set([...BUILT_IN_SIDEBAND_EXTENSION_URIS, ...deploymentUris])];
}

/** Every extension this deployment understands. */
export const understoodExtensions = (): string[] => understoodExtensionUris(sidebandExtensionUris());
