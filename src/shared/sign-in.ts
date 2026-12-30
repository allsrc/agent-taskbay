/** Why a sign-in did not work. It travels in the address of the sign-in page, so it says nothing about the person or the provider's answer. */
export const SIGN_IN_REASONS = ["denied", "not_a_member", "expired", "provider", "configuration", "too_many"] as const;
export type SignInReason = (typeof SIGN_IN_REASONS)[number];
