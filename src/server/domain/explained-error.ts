/**
 * A failure whose text was written for the person who asked, such as why an agent could not be reached. The text of any other error stays on
 * the server, because it can quote the database. An error that also has a `status` of its own needs no such mark.
 */
export class ExplainedError extends Error { readonly explained = true; }

/** Asked by property, not by class: Next.js bundles each route on its own, and several routes can wait for one check of an agent. */
export const isExplained = (error: unknown): error is Error => error instanceof Error && "explained" in error && error.explained === true;
