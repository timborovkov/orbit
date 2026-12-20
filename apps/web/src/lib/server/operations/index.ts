import 'server-only';

import { operateOperations } from '@/lib/server/operations/operate';
import { readOperations } from '@/lib/server/operations/read';

export const operations = [...readOperations, ...operateOperations];
