import { briefValues } from '@/lib/brief-texts';
import type { FormValues } from '@/lib/form-values';
import type { AgentConfig } from '@/lib/runtime/config';
import { configuredXQueries } from '@/lib/runtime/x/search-query';

/** A template as its action reads it. The action saves all of it, whichever part was changed. */
export function templateValues(template: {
  id: string;
  revision: number;
  config: AgentConfig;
}): FormValues {
  const { config } = template;
  return [
    ['templateId', template.id],
    ['revision', String(template.revision)],
    ...briefValues(config).filter(([name]) => name !== 'name'),
    ['xDiscoveryPaused', String(config.xDiscoveryPaused ?? false)],
    ['xSearchQuerySettings', JSON.stringify(configuredXQueries(config))],
    ['models', JSON.stringify(config.models)],
  ];
}
