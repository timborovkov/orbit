import Link from 'next/link';

import { agentLinks } from '@/lib/agent-links';
import { getPublishingActivity } from '@/lib/server/routine-queries';

const number = new Intl.NumberFormat('en');
const percent = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 1 });

export async function PublicationActivity({ agentId }: { agentId: string }) {
  const actions = await getPublishingActivity(agentId);
  if (!actions.length) return null;
  return (
    <section className="access-workbench" aria-label="Publishing activity">
      <div className="editor-section-heading">
        <h2>Publishing activity</h2>
      </div>
      {actions.map((action) => (
        <article key={action.id}>
          <p className="break-words whitespace-pre-wrap">{action.text}</p>
          {Boolean(action.threadPostIds?.length) && (
            <div>
              <p>
                {action.status === 'sent' ? 'Published thread' : 'Partially published thread'} ·{' '}
                {action.status}
              </p>
              {action.threadPostIds?.map((id, index) => (
                <a key={id} href={'https://x.com/i/web/status/' + id}>
                  Post {index + 1}{' '}
                </a>
              ))}
            </div>
          )}
          {action.runId && <Link href={agentLinks.run(agentId, action.runId)}>View run</Link>}
          {action.metrics.length ? (
            <ul className="muted">
              {action.metrics.map((metric) => (
                <li key={metric.hoursAfterPost}>
                  {metric.postAgeHours === null
                    ? `${metric.hoursAfterPost}h snapshot`
                    : `${number.format(Math.round(metric.postAgeHours * 10) / 10)}h after posting`}
                  {' · '}
                  {metric.impressions === null
                    ? 'Views unavailable'
                    : `${number.format(metric.impressions)} views`}
                  {metric.replies === null ? '' : ` · ${number.format(metric.replies)} replies`}
                  {metric.engagementRate === null
                    ? ''
                    : ` · ${percent.format(metric.engagementRate)} engagement`}
                  {metric.replyRate === null
                    ? ''
                    : ` · ${percent.format(metric.replyRate)} reply rate`}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">No metrics collected yet.</p>
          )}
        </article>
      ))}
    </section>
  );
}
