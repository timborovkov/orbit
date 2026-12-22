import 'server-only';

import { adminOperations } from '@/lib/server/operations/admin';
import { operateOperations } from '@/lib/server/operations/operate';
import { readOperations } from '@/lib/server/operations/read';
import { sessionOperations } from '@/lib/server/operations/sessions';

export const operations = [
  ...readOperations,
  ...operateOperations,
  ...sessionOperations,
  ...adminOperations,
];
