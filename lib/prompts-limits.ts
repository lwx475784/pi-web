/**
 * The prompt template field limits, shared by the route's validation
 * (lib/prompts-service.ts) and the panel's own checks. Browser-safe on
 * purpose: the client imports these values, and this module must never pull
 * in fs or the pi SDK.
 */
export const PROMPT_NAME_MAX_LENGTH = 64;
export const PROMPT_CONTENT_MAX_LENGTH = 60_000;
export const PROMPT_DESCRIPTION_MAX_LENGTH = 200;
export const PROMPT_ARGUMENT_HINT_MAX_LENGTH = 60;

/** A command name doubles as a file name: letters, digits, dots, dashes and underscores, no leading dash. */
export const PROMPT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;