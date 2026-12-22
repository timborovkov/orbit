import { Cpu, Fingerprint, Radar, SlidersHorizontal } from 'lucide-react';

/** The parts of a template, which edits every default in one form. */
export const templateSections = [
  {
    id: 'identity',
    title: 'Identity',
    icon: Fingerprint,
    summary: 'Role and purpose',
    description: 'Set the role, mission and voice for new agents using this template.',
    fields: ['role', 'mission', 'personality'],
  },
  {
    id: 'behaviour',
    title: 'Behaviour',
    icon: SlidersHorizontal,
    summary: 'Decisions and replies',
    description: 'Explain how the agent should act and which conversations deserve a response.',
    fields: ['instructions', 'engagementCriteria'],
  },
  {
    id: 'discovery',
    title: 'Discovery',
    icon: Radar,
    summary: 'Find posts on X',
    description:
      'Choose what to search for on X. Leave the queries empty to keep automatic searches off.',
    fields: [] as string[],
  },
  {
    id: 'models',
    title: 'Models',
    icon: Cpu,
    summary: 'Main and delegated reading',
    description: 'Choose the model that does the work and the one that reads for it.',
    fields: [] as string[],
  },
];
