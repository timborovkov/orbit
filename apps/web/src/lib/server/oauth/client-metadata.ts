import 'server-only';

import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { isIP } from 'node:net';

import { and, eq, sql } from 'drizzle-orm';

import { db } from '@/lib/db';
import {
  CLIENT_METADATA_MAX_BYTES,
  clientIdUrlProblem,
  type ClientMetadata,
  clientMetadataCacheSeconds,
  parseClientMetadataDocument,
} from '@/lib/oauth';
import { isPublicAddress } from '@/lib/runtime/research/urls';
import { oauthClients } from '@/lib/schema';
import { revokeClientGrants } from '@/lib/server/oauth/grants';

const FETCH_TIMEOUT_MS = 5000;
/** One fetch per client ID URL per window, so Orbit is no fetch amplifier. */
const FETCH_INTERVAL_MS = 30_000;
// In memory: Orbit runs a single web service (see architecture.md).
const lastFetchAt = new Map<string, number>();

/** A response to the metadata GET; the body is at most the size cap plus one byte. */
export type ClientMetadataResponse = { status: number; cacheControl: string | null; body: string };
/** Fetches a client ID URL. Throws on network failure; tests inject their own. */
export type ClientMetadataFetcher = (
  url: URL,
  signal: AbortSignal,
) => Promise<ClientMetadataResponse>;

/** A refusal that a later retry will not fix, unlike a network failure. */
class MetadataRefused extends Error {}

/**
 * GETs the document over a connection pinned to a vetted public address, so a
 * second DNS answer cannot redirect it to an internal service. TLS still
 * verifies the certificate against the hostname (SNI). No cookies, no
 * credentials, no redirects, at most the size cap plus one byte read.
 */
async function fetchClientMetadata(url: URL, signal: AbortSignal): Promise<ClientMetadataResponse> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const literal = isIP(host) !== 0;
  const addresses = literal
    ? [{ address: host, family: isIP(host) }]
    : await lookup(host, { all: true, verbatim: true });
  signal.throwIfAborted();
  if (!addresses.length || !addresses.every(({ address }) => isPublicAddress(address)))
    throw new MetadataRefused('The client ID URL does not resolve to a public address.');
  const [target] = addresses;
  if (!target) throw new MetadataRefused('The client ID URL does not resolve.');
  return new Promise((resolve, reject) => {
    const outgoing = request(
      {
        host: target.address,
        family: target.family,
        port: url.port || 443,
        path: url.pathname,
        method: 'GET',
        servername: literal ? undefined : host,
        headers: { host: url.host, accept: 'application/json' },
        agent: false,
        signal,
      },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        const done = () => {
          const header = response.headers['cache-control'];
          return {
            status: response.statusCode ?? 0,
            cacheControl: typeof header === 'string' ? header : null,
            body: Buffer.concat(chunks)
              .subarray(0, CLIENT_METADATA_MAX_BYTES + 1)
              .toString('utf8'),
          };
        };
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          chunks.push(chunk);
          if (size > CLIENT_METADATA_MAX_BYTES) {
            response.destroy();
            resolve(done());
          }
        });
        response.on('end', () => resolve(done()));
        response.on('error', reject);
      },
    );
    outgoing.on('error', reject);
    outgoing.end();
  });
}

type FetchOutcome =
  | { ok: true; metadata: ClientMetadata; cacheSeconds: number }
  /** `transient` failures may fall back to a cached document; `invalid` revokes grants. */
  | { ok: false; reason: 'transient' | 'refused' | 'invalid'; message: string };

async function fetchAndValidate(
  clientId: string,
  fetchDocument: ClientMetadataFetcher,
): Promise<FetchOutcome> {
  let response: ClientMetadataResponse;
  try {
    response = await fetchDocument(new URL(clientId), AbortSignal.timeout(FETCH_TIMEOUT_MS));
  } catch (error) {
    return error instanceof MetadataRefused
      ? { ok: false, reason: 'refused', message: error.message }
      : { ok: false, reason: 'transient', message: 'Orbit could not reach the client ID URL.' };
  }
  if (response.status >= 500)
    return {
      ok: false,
      reason: 'transient',
      message: `The client ID URL answered with HTTP ${response.status}.`,
    };
  if (response.status !== 200)
    return {
      ok: false,
      reason: 'refused',
      message: `The client ID URL answered with HTTP ${response.status}${
        response.status >= 300 && response.status < 400 ? '; Orbit follows no redirects' : ''
      }.`,
    };
  if (Buffer.byteLength(response.body) > CLIENT_METADATA_MAX_BYTES)
    return {
      ok: false,
      reason: 'invalid',
      message: 'The client metadata document is larger than 5 KB.',
    };
  let document: unknown;
  try {
    document = JSON.parse(response.body);
  } catch {
    return { ok: false, reason: 'invalid', message: 'The client metadata document is not JSON.' };
  }
  const parsed = parseClientMetadataDocument(document, clientId);
  if (!parsed.ok) return { ok: false, reason: 'invalid', message: parsed.message };
  return {
    ok: true,
    metadata: parsed.metadata,
    cacheSeconds: clientMetadataCacheSeconds(response.cacheControl),
  };
}

/** Claims the URL's fetch slot; false while an earlier fetch is too recent. */
function claimFetchSlot(clientId: string) {
  const now = Date.now();
  const last = lastFetchAt.get(clientId);
  if (last !== undefined && now - last < FETCH_INTERVAL_MS) return false;
  if (lastFetchAt.size > 1000)
    for (const [key, at] of lastFetchAt) if (now - at >= FETCH_INTERVAL_MS) lastFetchAt.delete(key);
  lastFetchAt.set(clientId, now);
  return true;
}

type MetadataClient =
  | { kind: 'client'; client: ClientMetadata }
  /** The document needs fetching, which only a signed-in administrator may cause. */
  | { kind: 'sign_in' }
  | { kind: 'invalid'; message: string };

/**
 * Resolves a Client ID Metadata Document client for the authorization
 * endpoint: the cached document while it is fresh, otherwise a fetch when
 * `allowFetch` (the caller has an administrator session). A transient fetch
 * failure keeps the previously valid document; an invalid document refuses
 * the client and revokes its grants. The token and revocation endpoints never
 * fetch: they use the stored row.
 */
export async function resolveMetadataDocumentClient(
  clientId: string,
  appUrl: string,
  options: { allowFetch: boolean; fetchDocument?: ClientMetadataFetcher },
): Promise<MetadataClient> {
  const problem = clientIdUrlProblem(clientId, appUrl);
  if (problem) return { kind: 'invalid', message: problem };
  const [cached] = await db()
    .select({
      clientName: oauthClients.clientName,
      redirectUris: oauthClients.redirectUris,
      fresh: sql<boolean>`coalesce(${oauthClients.metadataExpiresAt} > now(), false)`,
    })
    .from(oauthClients)
    .where(and(eq(oauthClients.clientId, clientId), eq(oauthClients.kind, 'metadata_document')));
  const stored = cached && { clientName: cached.clientName, redirectUris: cached.redirectUris };
  if (cached?.fresh && stored) return { kind: 'client', client: stored };
  if (!options.allowFetch) return { kind: 'sign_in' };
  if (!claimFetchSlot(clientId))
    return stored
      ? { kind: 'client', client: stored }
      : {
          kind: 'invalid',
          message: 'Orbit fetched this client’s metadata moments ago. Try again in 30 seconds.',
        };

  const outcome = await fetchAndValidate(clientId, options.fetchDocument ?? fetchClientMetadata);
  if (outcome.ok) {
    const { metadata, cacheSeconds } = outcome;
    const expiresAt = sql`now() + make_interval(secs => ${cacheSeconds})`;
    await db()
      .insert(oauthClients)
      .values({
        clientId,
        kind: 'metadata_document',
        clientName: metadata.clientName,
        redirectUris: metadata.redirectUris,
        metadataFetchedAt: sql`now()`,
        metadataExpiresAt: expiresAt,
      })
      .onConflictDoUpdate({
        target: oauthClients.clientId,
        set: {
          clientName: metadata.clientName,
          redirectUris: metadata.redirectUris,
          metadataFetchedAt: sql`now()`,
          metadataExpiresAt: expiresAt,
        },
      });
    return { kind: 'client', client: metadata };
  }
  if (outcome.reason === 'transient' && stored) return { kind: 'client', client: stored };
  // A previously valid document became invalid: end every grant the client holds.
  if (outcome.reason === 'invalid' && stored)
    await revokeClientGrants(clientId, 'its client metadata document is no longer valid');
  return { kind: 'invalid', message: outcome.message };
}
