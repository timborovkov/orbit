import { PriceBadge } from '@/app/price-badge';
import { ExternalLink } from '@/components/external-link';
import type { ResearchKeySource } from '@/lib/research';
import { startingTools } from '@/lib/starting-tools';
import { groupTools, pricesCheckedOn, priceSources, toolPrice } from '@/lib/tool-prices';

/** One tool for each distinct price; the variants beside them cost the same. */
const listed = [
  'x.post',
  'x.reply',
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

/** Every price in one place, so an administrator can compare before turning something on. */
export function ToolPriceList({ research }: { research: ResearchKeySource }) {
  return (
    <section className="access-workbench space-y-4" aria-labelledby="prices-heading">
      <div className="editor-section-heading">
        <h2 id="prices-heading">What things cost</h2>
        <p className="muted">
          What each provider charges you for one use. Free means nothing beyond the AI model, which
          OpenRouter charges for on every task.
        </p>
      </div>
      {groupTools(listed).map(({ title, note, tools }) => (
        <section key={title} aria-label={title}>
          <h3>{title}</h3>
          {note && <p className="muted">{note}</p>}
          <ul className="setting-list price-list" role="list">
            {tools.map((id) => {
              const price = toolPrice(id, research);
              return (
                <li key={id}>
                  <div>
                    <strong>{id === 'email.send' ? 'Reply to email' : startingTools[id]}</strong>
                    <p className="muted">{price?.detail}</p>
                  </div>
                  <PriceBadge price={price} />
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
            {index > 0 && ' and '}
            <ExternalLink className="person-source-link" href={href}>
              {name}
            </ExternalLink>
          </span>
        ))}
        .
      </p>
    </section>
  );
}
