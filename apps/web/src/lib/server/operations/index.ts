import 'server-only';

import { adminOperations } from '@/lib/server/operations/admin';
import { missionOperations } from '@/lib/server/operations/mission';
import { operateOperations } from '@/lib/server/operations/operate';
import { readOperations } from '@/lib/server/operations/read';
import { sessionOperations } from '@/lib/server/operations/sessions';

export const operations = [
  ...readOperations,
  ...operateOperations,
  ...missionOperations,
  ...sessionOperations,
  ...adminOperations,
];
