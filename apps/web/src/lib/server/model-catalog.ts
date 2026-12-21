import 'server-only';

import { requireAdmin } from '@/lib/auth';
import { channelModelOptions } from '@/lib/runtime/channels/registry';
import { type ModelCapability, parseModelCatalog } from '@/lib/runtime/model-capabilities';

const hour = 60 * 60 * 1000;
let cache: { models: ModelCapability[]; expires: number; available: boolean } | undefined;
let loading: Promise<NonNullable<typeof cache>> | undefined;

export function loadModelCatalog() {
  if (cache && Date.now() < cache.expires) return Promise.resolve(cache);
  loading ??= refreshModelCatalog().finally(() => {
    loading = undefined;
  });
  return loading;
}

async function refreshModelCatalog() {
  try {
    const response = await fetch('https://openrouter.ai/api/v1/models', {
      signal: AbortSignal.timeout(2500),
      cache: 'no-store',
    });
    if (!response.ok) throw new Error('Model catalog unavailable.');
    cache = {
      models: parseModelCatalog(await response.json()),
      expires: Date.now() + hour,
      available: true,
    };
  } catch {
    cache = { models: cache?.models ?? [], expires: Date.now() + 30_000, available: false };
  }
  return cache;
}

export async function getModelEditorOptions() {
  await requireAdmin();
  const { models, available } = await loadModelCatalog();
  return { models, available, channels: channelModelOptions() };
}
