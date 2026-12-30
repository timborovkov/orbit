/** API token rules shared by Settings and the server (no Node or server imports). */
import type { Scope } from '@/lib/principal';

/** Recognisable so secret scanners and people can tell an Orbit token apart. */
export const API_TOKEN_PREFIX = 'orbit_pat_';
/** Non-secret leading characters shown in Settings to tell tokens apart. */
export const API_TOKEN_DISPLAY_LENGTH = API_TOKEN_PREFIX.length + 6;
const TOKEN_BODY = /^[A-Za-z0-9_-]{43}$/;

export const API_TOKEN_EXPIRY_DAYS = [30, 90, 365] as const;

export const scopeLabels: Record<Scope, string> = {
  read: 'Read only',
  operate: 'Read and operate',
  admin: 'Everything',
};

export const API_TOKEN_SCOPE_HELP: Record<Scope, string> = {
  read: 'See agents, activity, conversations, approvals, budgets, memory and knowledge.',
  operate:
    'Also decide approvals, pause or resume agents, try agents out and propose changes to them.',
  admin:
    'Also create agents, take them live, and change the pause for everyone, budgets and knowledge.',
};

/** The token from an `Authorization: Bearer orbit_pat_…` header, or null. */
export function parseBearerToken(header: string | null): string | null {
  const match = /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(header ?? '');
  const token = match?.[1];
  if (!token?.startsWith(API_TOKEN_PREFIX)) return null;
  return TOKEN_BODY.test(token.slice(API_TOKEN_PREFIX.length)) ? token : null;
}

/**
 * Audit name for a token. Names can be reused after revocation, so the
 * non-secret display prefix keeps each token's audit rows distinct.
 */
export function apiTokenActor(name: string, displayPrefix: string) {
  return `${name} (API token ${displayPrefix}…)`;
}
