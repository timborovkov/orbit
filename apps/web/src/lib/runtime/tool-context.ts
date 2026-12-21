import { AsyncLocalStorage } from 'node:async_hooks';

import type { ToolStage } from '@/lib/tool-access';

// Scope nested authorizations (including memory and knowledge queries) to the actual model call.
export const modelToolStage = new AsyncLocalStorage<ToolStage>();
