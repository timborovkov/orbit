// OpenRouter endpoint tags are provider slugs optionally followed by a variant or region.
export function upstreamProvider(endpoint: string) {
  return endpoint.split('/', 1)[0]!.toLowerCase();
}

export function throttledProviders(payload: Record<string, unknown>) {
  const previous = Array.isArray(payload.throttledProviders)
    ? payload.throttledProviders.filter((value): value is string => typeof value === 'string')
    : [];
  if (typeof payload.throttledEndpoint !== 'string') return previous;
  const last = upstreamProvider(payload.throttledEndpoint);
  return [...previous.filter((provider) => provider !== last), last];
}
