import {
  describeReasoning,
  type ModelCallRecord,
  modelStageLabels,
  samplingFields,
  samplingKeys,
} from '@/lib/runtime/model-profiles';

export function ModelCallDetails({ call, source }: { call: ModelCallRecord; source: string }) {
  const { profile, stage, generation } = call;
  return (
    <details className="evaluation-detail">
      <summary>
        <span>
          {modelStageLabels[stage]} · Call {generation}
        </span>
        <span className="muted">{profile.modelId}</span>
      </summary>
      <dl className="model-call-settings">
        <dt>Source</dt>
        <dd>{source}</dd>
        <dt>Output cap</dt>
        <dd>{profile.maxOutputTokens.toLocaleString()} tokens</dd>
        <dt>Reasoning</dt>
        <dd>{describeReasoning(profile.reasoning)}</dd>
        {samplingKeys.map((key) => (
          <div key={key}>
            <dt>{samplingFields[key].label}</dt>
            <dd>{profile[key] ?? 'Provider default'}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
