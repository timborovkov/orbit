'use client';

import { useState } from 'react';

import { useRouter } from 'next/navigation';

import { Search } from 'lucide-react';

import { accessSections, configurationSections } from '@/app/agent-settings-sections';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';

const accessSearchTerms: Partial<Record<(typeof accessSections)[number]['id'], string>> = {
  lifecycle: 'activate pause shadow live operating mode',
  budgets: 'spend cost limit daily monthly usage',
  approvals: 'X account token DM mentions posting approval threshold expiration channel grants',
  commitments: 'follow-up reminder schedule',
  consent: 'recipient opt in evidence',
  availability: 'enabled tools exceptions',
  feeds: 'X home timeline posts feed access',
  research: 'Firecrawl web search crawl seeds sources',
  openrouter: 'model provider API key credentials',
  treg: 'provider API key credentials catalog',
};

const destinations = [
  ...configurationSections.map((section) => ({
    title: section.title,
    context: 'Configuration',
    tab: 'configure',
    section: section.id,
    terms: [section.description, ...section.fields].join(' '),
  })),
  ...accessSections.map((section) => ({
    title: section.title,
    context: 'Access',
    tab: 'access',
    section: section.id,
    terms: [section.category, accessSearchTerms[section.id]].join(' '),
  })),
  {
    title: 'Routines',
    context: 'Setup',
    tab: 'routines',
    section: '',
    terms:
      'Email replies X discovery publishing sending mode delay schedule interval direct messages following strategy pinned handles cleanup target hard cap',
  },
  {
    title: 'Browser',
    context: 'Setup',
    tab: 'browser-settings',
    section: '',
    terms:
      'browsing sites accounts Reddit X log-in sign-in password authenticator open web read-only ask first full control',
  },
  ...[
    ['playground', 'Playground', 'Setup', 'test a prompt simulate draft'],
    ['knowledge', 'Knowledge', 'Resources', 'documents upload libraries search'],
    ['memory', 'Memory', 'Resources', 'retention evidence corrections forget'],
    ['x-dms', 'X DMs', 'Operations', 'direct messages conversations'],
    ['email', 'Email', 'Operations', 'inbox threads replies'],
    ['follow-ups', 'Follow-ups', 'Operations', 'reminders commitments due'],
    ['following', 'Following', 'Operations', 'X followers follow back relationships'],
    ['browser', 'Browser', 'Operations', 'live view takeover screenshots steps human check'],
    ['history', 'History', 'Operations', 'run logs replay failures'],
    ['approvals', 'Approvals', 'Operations', 'review pending proposals'],
  ].map(([tab, title, context, terms]) => ({ tab, title, context, terms, section: '' })),
];

export function AgentSettingsFinder() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const words = query.toLowerCase().trim().split(/\s+/);
  const results = destinations.filter((item) => {
    if (!query.trim()) {
      return (
        ['identity', 'models', 'budgets', 'openrouter'].includes(item.section) ||
        item.tab === 'routines'
      );
    }
    const text = [item.title, item.context, item.terms].join(' ').toLowerCase();
    return words.every((word) => text.includes(word));
  });
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setQuery('');
      }}
    >
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm">
          <Search aria-hidden="true" />
          Find settings
        </Button>
      </DialogTrigger>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>Find settings or a workspace section</DialogTitle>
        <Input
          type="search"
          aria-label="Search settings"
          placeholder="Search by task or setting"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <div className="settings-results">
          {results.map((item) => (
            <button
              type="button"
              key={item.tab + item.section}
              onClick={() => {
                const url = new URL(window.location.href);
                url.searchParams.delete('run');
                url.hash = '';
                url.searchParams.set('tab', item.tab);
                if (item.section)
                  url.searchParams.set(
                    item.tab === 'configure' ? 'config' : 'access',
                    item.section,
                  );
                router.push(url.pathname + url.search, { scroll: false });
                setOpen(false);
              }}
            >
              <span>{item.title}</span>
              <small>{item.context}</small>
            </button>
          ))}
          {!results.length && <p role="status">No settings match “{query}”.</p>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
