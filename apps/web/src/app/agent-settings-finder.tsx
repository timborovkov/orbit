'use client';

import { useState } from 'react';

import { useRouter } from 'next/navigation';

import { Search } from 'lucide-react';

import { settingsSections } from '@/app/agent-settings-sections';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';

const destinations = [
  ...settingsSections.map(({ id, title, terms }) => ({
    title,
    context: 'Settings',
    tab: 'access',
    section: id,
    terms,
  })),
  ...[
    [
      'configure',
      'Brief',
      'Agent',
      'name role mission personality tone voice instructions prompt who to respond to engagement criteria picture identity behaviour',
    ],
    ['email-channel', 'Email address', 'Channels', 'inbox mailbox connect turn on'],
    ['x-channel', 'X account', 'Channels', 'twitter connect token reconnect approval AI replies'],
    [
      'browser-settings',
      'Browser',
      'Channels',
      'browsing sites accounts Reddit X log-in sign-in password authenticator open web read-only ask first full control',
    ],
    ['playground', 'Try it out', 'Agent', 'test playground prompt simulate draft example'],
    ['knowledge', 'Knowledge', 'Agent', 'documents upload libraries search'],
    ['memory', 'Memory', 'Agent', 'retention evidence corrections forget'],
    ['approvals', 'Approvals', 'Inbox', 'review pending proposals'],
    ['email', 'Email', 'Inbox', 'threads messages'],
    ['x-dms', 'X DMs', 'Inbox', 'direct messages conversations'],
    ['schedules', 'Schedules', 'Routines', 'reminders follow-ups recurring due'],
    ['log', 'What it did', 'Activity', 'log session work'],
    ['history', 'History', 'Activity', 'run logs replay failures'],
    ['following', 'Following', 'Activity', 'X followers follow back relationships'],
    ['browser', 'Browser', 'Activity', 'live view takeover screenshots steps human check'],
  ].map(([tab, title, context, terms]) => ({ tab, title, context, terms, section: '' })),
  ...[
    [
      'x.publication',
      'Publish posts',
      'posting publishing schedule how often time of day quiet hours topics formats trends facts',
    ],
    [
      'x.discovery',
      'Find conversations to join',
      'discovery search queries filters skip how often X twitter',
    ],
    [
      'x.public-replies',
      'Reply to mentions and comments',
      'mentions replies delay images quotes X',
    ],
    ['x_dm.inbox', 'Answer direct messages', 'DM direct messages replies delay X'],
    [
      'x.following',
      'Follow the right people',
      'following strategy pinned handles cleanup limits X',
    ],
    ['timeline', 'Read the home timeline', 'home timeline feed scroll X'],
    ['email.inbox', 'Reply to email', 'email reply delay sending'],
    ['introductions', 'Introduce people', 'introductions email'],
  ].map(([section, title, terms]) => ({
    tab: 'routines',
    title,
    context: 'Routines',
    terms: `routine ${terms}`,
    section,
  })),
];
const suggested = new Set([
  'configure',
  'x.publication',
  'x.discovery',
  'x-channel',
  'budgets',
  'approvals',
]);

export function AgentSettingsFinder() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const words = query.toLowerCase().trim().split(/\s+/);
  const results = destinations.filter((item) => {
    if (!query.trim()) return suggested.has(item.section || item.tab) && item.context !== 'Inbox';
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
        <Button variant="ghost" size="icon-sm" aria-label="Find a setting" title="Find a setting">
          <Search aria-hidden="true" />
        </Button>
      </DialogTrigger>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>Find a setting or page</DialogTitle>
        <Input
          type="search"
          aria-label="Search settings"
          placeholder="Try “posting”, “spending” or “tone”"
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
                for (const key of ['run', 'config', 'access', 'xConnection', 'routine'])
                  url.searchParams.delete(key);
                url.hash = '';
                url.searchParams.set('tab', item.tab);
                if (item.section)
                  url.searchParams.set(
                    item.tab === 'routines' ? 'routine' : 'access',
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
