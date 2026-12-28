export const tregOperations = {
  'treg.web.search': 'Search the web',
  'treg.google.serp.organic': 'Look up Google organic results',
  'treg.people.search': 'Search for people',
  'treg.companies.enrich': 'Enrich a company profile',
  'treg.people.email.verify': 'Verify an email address',
} as const;

export type TregOperation = keyof typeof tregOperations;
export type TregKeySource = 'agent' | 'environment' | 'missing';

export function isTregOperation(value: string): value is TregOperation {
  return Object.hasOwn(tregOperations, value);
}

export type TregContract = {
  endpoint: string;
  provider: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  title: string;
  kind: string;
  parameters: Record<string, unknown>;
  effect: 'lookup' | 'write';
  price: string;
  /** Treg serves it free up to a daily limit. */
  free?: true;
  async: boolean;
  continuation?: {
    id_from: string;
    poll: { endpoint: string; param: { name: string } };
    status: { path: string; success: string[]; failure: string[] };
    result?: { path?: string; fetch?: string; fetch_param?: { name: string; value_from?: string } };
    interval?: number;
  };
  privateBinding?: string;
  credentialBinding?: string;
};
export function isCatalogCapability(id: string) {
  return /^treg\.(lookup|write)\.[a-f0-9]{32}$/.test(id);
}
export function isTregCapability(id: string) {
  return isTregOperation(id) || isCatalogCapability(id);
}

export type TregWriteReview = { operation: string; method: string; path: string; input: unknown };
