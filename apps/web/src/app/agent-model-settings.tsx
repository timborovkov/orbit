'use client';

import { useId, useState } from 'react';

import { saveConfiguration, saveCredential } from '@/actions/workspace';
import { type ModelEditorOptions, ModelProfilesEditor } from '@/app/model-profiles-editor';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { EditRow } from '@/components/edit-row';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import type { ModelProfiles } from '@/lib/runtime/model-profiles';
import type { OpenRouterKeySource } from '@/lib/runtime/openrouter-key';

/** Saves the key and the models as the two separate things they are, and only what was changed. */
async function saveModelAndKey(form: FormData, savedModels: string) {
  const entered = form.get('credential');
  form.delete('credential');
  const key = typeof entered === 'string' && entered.trim();
  if (key) {
    const credential = new FormData();
    credential.set('agentId', form.get('agentId') ?? '');
    credential.set('credential', key);
    const result = await saveCredential(credential);
    if ('error' in result && result.error) return result;
  }
  if (form.get('models') === savedModels)
    return { message: key ? 'Key saved.' : 'Nothing was changed.' };
  return saveConfiguration(form);
}

function RemoveKey({ agentId, name }: { agentId: string; name: string }) {
  const { toast } = useToast();
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        className="danger-action"
        onClick={() => {
          setAsking(true);
        }}
      >
        Remove its key
      </Button>
      <ConfirmDialog
        open={asking}
        title={`Remove ${name}’s own key?`}
        description="It uses the shared key from then on. Without a shared key it cannot work."
        confirmLabel="Remove key"
        pendingLabel="Removing…"
        onClose={() => {
          setAsking(false);
        }}
        onConfirm={async () => {
          const form = new FormData();
          form.set('agentId', agentId);
          form.set('revoke', 'true');
          try {
            const result = await saveCredential(form);
            if ('error' in result && result.error) toast(result.error, { variant: 'error' });
            else toast('Key removed');
          } catch {
            toast('Unable to remove the key. Try again.', { variant: 'error' });
          }
        }}
      />
    </>
  );
}

const keyText: Record<OpenRouterKeySource, string> = {
  agent: 'It has its own key. Enter a new one to replace it.',
  environment: 'It uses the shared key. Enter one here to bill it separately.',
  none: 'It cannot work until you enter a key from your OpenRouter account.',
};

/** Which model thinks for the agent, and whose key pays for it. */
export function AgentModelSettings({
  agentId,
  name,
  version,
  models,
  options,
  keySource,
}: {
  agentId: string;
  name: string;
  version: number;
  models: ModelProfiles;
  options: ModelEditorOptions;
  keySource: OpenRouterKeySource;
}) {
  const keyField = useId();
  const { modelId } = models.defaults.main;
  const model = options.models.find(({ id }) => id === modelId)?.name ?? modelId;
  return (
    <EditRow
      id="model"
      label="AI model and key"
      value={
        keySource === 'none'
          ? 'No key yet, so it cannot work'
          : `${model}, with ${keySource === 'agent' ? 'its own key' : 'the shared key'}`
      }
      problem={keySource === 'none'}
      action={(form) => saveModelAndKey(form, JSON.stringify(models))}
      aside={keySource === 'agent' && <RemoveKey agentId={agentId} name={name} />}
    >
      <input type="hidden" name="agentId" value={agentId} />
      <input type="hidden" name="version" value={version} />
      <input type="hidden" name="section" value="models" />
      <Field>
        <FieldLabel htmlFor={keyField}>OpenRouter key</FieldLabel>
        <Input
          id={keyField}
          type="password"
          name="credential"
          autoComplete="new-password"
          maxLength={512}
          aria-describedby={`${keyField}-hint`}
        />
        <FieldDescription id={`${keyField}-hint`}>
          {keyText[keySource]} Keys are stored encrypted and never shown again.
        </FieldDescription>
      </Field>
      <ModelProfilesEditor initial={models} options={options} />
    </EditRow>
  );
}
