'use client';

import { Price } from '@/app/price';
import { useHydrated } from '@/app/use-hydrated';
import { ExternalLink } from '@/components/external-link';
import { SettingRow } from '@/components/setting-row';
import { Sheet, SheetContent, SheetTrigger } from '@/components/ui/sheet';
import type { ResearchKeySource } from '@/lib/research';
import { startingTools } from '@/lib/starting-tools';
import { groupTools, pricesCheckedOn, priceSources, toolPrice } from '@/lib/tool-prices';

/** One tool for each distinct price; the variants beside them cost the same. */
const listed = [
  'x.post',
  'x.reply',
  'x.engage',
  'x_dm.reply',
  'social.feed',
  'x.follow',
  'x.unfollow',
  'web.search',
  'web.read',
  'web.crawl',
  'email.send',
  'email.introduction',
  'treg.people.search',
  'treg.companies.enrich',
  'browser.task',
  'knowledge.search',
  'people.search',
  'commitments.schedule_follow_up',
  'commitments.wait_for_reply',
];

/** Every price in one place, to compare before turning something on. */
export function ToolPricesRow({
  research,
}: {
  research: { keySource: ResearchKeySource; treg: boolean };
}) {
  const hydrated = useHydrated();
  return (
    <Sheet>
      <SheetTrigger asChild>
        <SettingRow label="What things cost" value="Prices by provider" disabled={!hydrated} />
      </SheetTrigger>
      <SheetContent
        title="What things cost"
        description="What a provider charges you for one use. Free means nothing beyond the AI model, which every task pays for."
      >
        <div className="sheet-body">
          {groupTools(listed).map(({ title, note, tools }) => (
            <section key={title} className="price-group" aria-label={title}>
              <h3>{title}</h3>
              {note && <p className="muted">{note}</p>}
              <ul role="list">
                {tools.map((id) => {
                  const price = toolPrice(id, research);
                  return (
                    <li key={id}>
                      <span>{id === 'email.send' ? 'Reply to email' : startingTools[id]}</span>
                      <Price of={price} />
                      <p className="muted">{price?.detail}</p>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
          <p className="muted">
            Connected tools cost whatever their own provider charges. Prices checked on{' '}
            {pricesCheckedOn}. See the current{' '}
            {priceSources.map(({ name, href }, index) => (
              <span key={href}>
                {index > 0 && (index === priceSources.length - 1 ? ' and ' : ', ')}
                <ExternalLink className="person-source-link" href={href}>
                  {name}
                </ExternalLink>
              </span>
            ))}
            .
          </p>
        </div>
      </SheetContent>
    </Sheet>
  );
}
