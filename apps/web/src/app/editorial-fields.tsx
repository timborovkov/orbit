import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import type { EditorialPolicy } from '@/lib/runtime/x/editorial-policy';
import type { getXReplyConnection } from '@/lib/server/x-reply-connection';
export function EditorialFields({
  prefix,
  connection,
  policy,
}: {
  prefix: string;
  connection: Awaited<ReturnType<typeof getXReplyConnection>>['connection'];
  policy?: EditorialPolicy;
}) {
  const formats = new Set(policy?.formats);
  return (
    <fieldset className="editorial-policy">
      <legend>Publishing policy</legend>
      <label>
        <input type="checkbox" name="editorialEnabled" defaultChecked={Boolean(policy)} /> Apply
        publishing policy
      </label>
      {connection?.trendSnapshot && (
        <section aria-label="Recent trend signals">
          {connection.trendSnapshot.availability && (
            <p>Personalized feed · {connection.trendSnapshot.availability}</p>
          )}
          {connection.trendSnapshot.signals
            .filter((s) => Date.parse(s.expiresAt) > Date.now())
            .map((s) => (
              <p key={s.source + s.topic}>
                <strong>{s.topic}</strong> · {s.source}
                <br />
                {s.evidence} Observed {s.observedAt}. Expires {s.expiresAt}.
              </p>
            ))}
        </section>
      )}
      {connection?.publishScope && !connection.revokedAt && (
        <fieldset>
          <legend>Allowed post formats</legend>
          {(
            ['thread', 'repost', ...(connection.mediaScope ? ['image' as const] : [])] as const
          ).map((format) => (
            <label key={format}>
              <input
                name="formats"
                value={format}
                type="checkbox"
                defaultChecked={formats.has(format)}
              />{' '}
              {format === 'thread'
                ? 'Thread'
                : format === 'image'
                  ? 'Image with alt text'
                  : 'Native repost'}
            </label>
          ))}
          {['Premium', 'PremiumPlus'].includes(connection.subscriptionType ?? '') ? (
            <label>
              <input
                name="formats"
                type="checkbox"
                value="long"
                defaultChecked={formats.has('long')}
              />{' '}
              Native long-form post
            </label>
          ) : (
            <p className="muted">Native long-form publishing requires verified X Premium access.</p>
          )}
          <label>
            <input
              name="formats"
              value="quote"
              type="checkbox"
              defaultChecked={formats.has('quote')}
            />{' '}
            I verified Enterprise quote-post entitlement for this account and enable quote posts
          </label>
        </fieldset>
      )}
      <label>
        <input name="providerTrends" type="checkbox" defaultChecked={policy?.providerTrends} />{' '}
        Check X personalized trend availability when planning a post
      </label>
      <div className="editorial-preferences">
        {(
          [
            ['timezone', 'Timezone', 'UTC'],
            ['topics', 'Topics', ''],
            ['formatMix', 'Preferred format mix', ''],
            ['weeklyMinimum', 'Preferred weekly minimum', 3],
            ['weeklyMaximum', 'Preferred weekly maximum', 5],
            ['spacingHours', 'Minimum spacing (hours)', 6],
            ['dailyLimit', 'Daily publication limit', 2],
          ] as const
        ).map(([key, label, fallback]) => (
          <Field key={key}>
            <FieldLabel htmlFor={prefix + key}>{label}</FieldLabel>
            <Input
              name={key}
              id={prefix + key}
              type={typeof fallback === 'number' ? 'number' : 'text'}
              defaultValue={policy?.[key] ?? fallback}
            />
          </Field>
        ))}
      </div>
      {(['preferred', 'quiet'] as const).map((period) => (
        <fieldset key={period} className="editorial-window">
          <legend>{period === 'quiet' ? 'Quiet hours' : 'Preferred posting window'}</legend>
          {(['start', 'end'] as const).map((edge) => {
            const name = period + (edge === 'start' ? 'Start' : 'End');
            return (
              <Field key={edge}>
                <FieldLabel htmlFor={prefix + name}>
                  {edge === 'start' ? 'From' : 'Until'}
                </FieldLabel>
                <Input
                  type="time"
                  id={prefix + name}
                  name={name}
                  defaultValue={policy?.[period]?.[edge]}
                />
              </Field>
            );
          })}
        </fieldset>
      ))}
    </fieldset>
  );
}
