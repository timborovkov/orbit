import {
  BookOpen,
  CalendarClock,
  Cpu,
  Fingerprint,
  Globe,
  KeyRound,
  PauseCircle,
  Plug,
  Radar,
  Scale,
  ShieldCheck,
  SlidersHorizontal,
  WalletCards,
} from 'lucide-react';

export const configurationSections = [
  {
    id: 'identity',
    title: 'Identity',
    icon: Fingerprint,
    summary: 'Profile and purpose',
    description: 'Give the agent a name and a goal it can work towards.',
    fields: ['name', 'role', 'mission', 'personality'],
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
    summary: 'Screen and respond',
    description: 'Set agent defaults and override them for individual channels.',
    fields: [] as string[],
  },
];

export const accessSections = [
  { id: 'lifecycle', category: 'Operation', title: 'Lifecycle', icon: PauseCircle },
  { id: 'budgets', category: 'Operation', title: 'Budgets', icon: WalletCards },
  { id: 'approvals', category: 'Permissions', title: 'Approval rules', icon: Scale },
  { id: 'commitments', category: 'Permissions', title: 'Commitments', icon: CalendarClock },
  { id: 'consent', category: 'Permissions', title: 'Consent', icon: ShieldCheck },
  { id: 'availability', category: 'Permissions', title: 'Tool availability', icon: ShieldCheck },
  { id: 'skills', category: 'Tools and connections', title: 'Skills', icon: BookOpen },
  { id: 'mcp', category: 'Tools and connections', title: 'MCP', icon: Plug },
  { id: 'feeds', category: 'Tools and connections', title: 'Social feeds', icon: Globe },
  { id: 'research', category: 'Tools and connections', title: 'Web research', icon: Globe },
  { id: 'treg', category: 'Tools and connections', title: 'Treg', icon: Plug },
  { id: 'openrouter', category: 'Tools and connections', title: 'OpenRouter', icon: KeyRound },
] as const;
