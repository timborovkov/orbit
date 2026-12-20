import 'server-only';

import { adminOperations } from '@/lib/server/operations/admin';
import { operateOperations } from '@/lib/server/operations/operate';
import { readOperations } from '@/lib/server/operations/read';

export const operations = [...readOperations, ...operateOperations, ...adminOperations];
