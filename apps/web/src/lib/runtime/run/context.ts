import { and, eq } from 'drizzle-orm';

import { db } from '@/lib/db';
import { loadPolicyContext } from '@/lib/policy/gateway';
import { loadChannelThread } from '@/lib/runtime/channels/thread';
import { retryableStore } from '@/lib/runtime/errors';
import { memoryRunSource } from '@/lib/runtime/memory/store';
import { memoryCaptureOrigin } from '@/lib/runtime/memory/types';
import { configuredRoutine } from '@/lib/runtime/routines/settings';
import { updateIfOwned } from '@/lib/runtime/run/ownership';
import type { RunScope } from '@/lib/runtime/run/scope';
import { discoveryRunBlockReason } from '@/lib/runtime/x/discovery-filters/staleness';
import { X_REPLY_ACTION } from '@/lib/runtime/x/reply-input';
import { readXThreadContext } from '@/lib/runtime/x/thread-context';
import { X_DISCOVERY_ACTOR, X_PROVIDER } from '@/lib/runtime/x/types';
import { sourceEvents } from '@/lib/schema';
import { matchingException, type ToolStage } from '@/lib/tool-access';

/**
 * Load policy, the triggering source event and the channel flags that shape this run.
 * Returns null after recording a terminal outcome for runs that must not proceed.
 */
export async function loadRunContext(state: RunScope) {
  const { run, agent, config, executionToken, origin, replay, adapter, profile, checkpointed } =
    state;
  const basePolicy = await retryableStore(() => loadPolicyContext(run.agentId, run.actor, run.id));
  if (!basePolicy) {
    await retryableStore(() =>
      updateIfOwned(run.id, executionToken, {
        status: 'failed',
        finishedAt: new Date(),
        result: { steps: [], actions: [], error: 'Agent unavailable for policy checks.' },
      }),
    );
    return null;
  }

  const [sourceEvent] =
    adapter && (adapter.publication || profile?.selectProposalTypes) && origin !== 'replay'
      ? await retryableStore(() =>
          db()
            .select({
              accountId: sourceEvents.accountId,
              externalId: sourceEvents.providerEventId,
              payload: sourceEvents.payload,
            })
            .from(sourceEvents)
            .where(
              and(
                eq(sourceEvents.runId, run.id),
                eq(sourceEvents.agentId, run.agentId),
                eq(sourceEvents.provider, adapter.id),
              ),
            ),
        )
      : [];
  if (origin === 'discovery' && run.actor === X_DISCOVERY_ACTOR && !sourceEvent?.accountId) {
    const reason = await retryableStore(() =>
      db().transaction((tx) => discoveryRunBlockReason(tx, run.agentId, run.id)),
    );
    if (reason) {
      await retryableStore(() =>
        updateIfOwned(run.id, executionToken, {
          status: 'interrupted',
          finishedAt: new Date(),
          result: {
            ...checkpointed,
            steps: checkpointed?.steps ?? [],
            actions: checkpointed?.actions ?? [],
            error: reason,
          },
        }),
      );
      return null;
    }
  }
  const publication =
    sourceEvent?.payload.kind === 'publication' && sourceEvent.externalId.startsWith('publication:')
      ? adapter?.publication
      : undefined;
  const followConfig = configuredRoutine(config.config, 'x.following');
  const following =
    followConfig.enabled && adapter?.id === 'x' && !publication
      ? {
          strategy: followConfig.following?.strategy ?? '',
          cleanup: followConfig.following?.cleanup ?? '',
          daily: sourceEvent?.payload.kind === 'following',
          cache: new Map(),
          observed: new Map(),
        }
      : undefined;
  const publishingRoutine =
    publication &&
    adapter?.routines?.find(
      ({ trigger, action }) => trigger === 'schedule' && action === publication.actionType,
    );
  const publicMaterial =
    publication && typeof sourceEvent?.payload.publicMaterial === 'string'
      ? sourceEvent.payload.publicMaterial
      : '';
  // Replay still evaluates x.reply against the case's author binding; only live
  // discovery loads the source-event target used for dispatch keys and delivery.
  const dmReplay = origin === 'replay' && adapter?.id === 'x_dm';
  const xChannel = adapter?.id === X_PROVIDER;
  // Bind shadow selections to a draft even if the account goes live before evaluation.
  const shadowFeedDraft =
    xChannel &&
    !publication &&
    origin !== 'replay' &&
    (sourceEvent?.payload.shadowFeedDraft === true ||
      (sourceEvent?.payload.kind === 'feed-post' && basePolicy.lifecycle === 'shadow'));
  const xReplyEnabled =
    !publication &&
    sourceEvent?.payload.kind !== 'following' &&
    xChannel &&
    (agent.manualXReplyReview ||
      shadowFeedDraft ||
      basePolicy.enabledTools.includes(X_REPLY_ACTION));
  const xDiscovery = origin !== 'replay' && xChannel;
  const xReplyLive = xDiscovery && xReplyEnabled;
  const source =
    !publication && memoryCaptureOrigin(run.origin)
      ? await retryableStore(() => memoryRunSource(run))
      : null;
  const discoveryThread = readXThreadContext(sourceEvent?.payload.discoveryThread);
  const channelThread = discoveryThread
    ? [
        ...discoveryThread.posts.map((post) => ({
          author: `${post.role} · X user ${post.author} · post ${post.id}`,
          text: post.text,
        })),
        ...discoveryThread.notes.map((text) => ({ author: 'Thread availability', text })),
      ]
    : source?.sourceKind === 'event'
      ? await retryableStore(() => loadChannelThread(run.agentId, run.id))
      : undefined;
  const allowsEvidence = (stage: ToolStage, tool: string) =>
    !matchingException(basePolicy.toolExceptions ?? [], tool, {
      ...basePolicy.toolContext,
      stage,
    });
  const recallQuery = source?.text.join('\n') ?? replay?.recallQuery ?? run.input;
  return {
    basePolicy,
    sourceEvent,
    publication,
    following,
    publishingRoutine,
    publicMaterial,
    dmReplay,
    xChannel,
    shadowFeedDraft,
    xReplyEnabled,
    xDiscovery,
    xReplyLive,
    source,
    channelThread,
    allowsEvidence,
    recallQuery,
  };
}
