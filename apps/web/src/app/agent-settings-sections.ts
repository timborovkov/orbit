import {
  BookOpen,
  CalendarClock,
  Cpu,
  Fingerprint,
  Globe,
  HandCoins,
  Handshake,
  Plug,
  Power,
  Radar,
  ShieldBan,
  ShieldQuestion,
  SlidersHorizontal,
  Tag,
} from 'lucide-react';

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
    summary: 'Screen and respond',
    description: 'Set agent defaults and override them for individual channels.',
    fields: [] as string[],
  },
];

const control = 'Control';
const abilities = 'What it can use';
const engine = 'Under the hood';

/** `terms` are the other words an administrator may search for. */
export const settingsSections = [
  {
    id: 'lifecycle',
    category: control,
    title: 'On, off and practice',
    icon: Power,
    terms: 'lifecycle activate pause shadow practice live stop operating mode',
  },
  {
    id: 'approvals',
    category: control,
    title: 'Ask me first',
    icon: ShieldQuestion,
    terms: 'approval rules review threshold expiration permission reject',
  },
  {
    id: 'budgets',
    category: control,
    title: 'Spending limits',
    icon: HandCoins,
    terms: 'budgets spend cost cap daily monthly usage requests',
  },
  {
    id: 'prices',
    category: control,
    title: 'What things cost',
    icon: Tag,
    terms: 'price pricing free paid tools X API credits Firecrawl Treg',
  },
  {
    id: 'skills',
    category: abilities,
    title: 'Skills',
    icon: BookOpen,
    terms: 'playbooks how-to instructions library',
  },
  {
    id: 'research',
    category: abilities,
    title: 'Web research',
    icon: Globe,
    terms: 'Firecrawl web search crawl seeds sources',
  },
  {
    id: 'commitments',
    category: abilities,
    title: 'Follow-ups',
    icon: CalendarClock,
    terms: 'commitments reminder schedule wait for reply',
  },
  {
    id: 'consent',
    category: abilities,
    title: 'People and introductions',
    icon: Handshake,
    terms: 'recipient consent opt in evidence introduce',
  },
  {
    id: 'mcp',
    category: abilities,
    title: 'Connected tools',
    icon: Plug,
    terms: 'MCP servers connections integrations',
  },
  {
    id: 'treg',
    category: abilities,
    title: 'Company and people data',
    icon: Plug,
    terms: 'Treg provider API key credentials catalog',
  },
  {
    id: 'models',
    category: engine,
    title: 'AI model',
    icon: Cpu,
    terms:
      'OpenRouter provider API key credentials connection evaluator main reasoning temperature',
  },
  {
    id: 'availability',
    category: engine,
    title: 'Blocked tools',
    icon: ShieldBan,
    terms: 'tool availability enabled exceptions',
  },
] as const;
