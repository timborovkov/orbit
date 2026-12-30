// OpenRouter endpoint tags are provider slugs optionally followed by a variant or region.
export function upstreamProvider(endpoint: string) {
  return endpoint.split('/', 1)[0].toLowerCase();
}
