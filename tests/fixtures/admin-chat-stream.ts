import { closeDb } from '@/lib/db';
import { processSimulationJob } from '@/lib/runtime/execute';
import { openRouterInference } from '@/lib/runtime/openrouter';

const finalText = 'This team requested a demo and gave a timeline.';
const preview = 'This team requested a demo';
const decision = JSON.stringify({
  answer: finalText,
  relevant: true,
  priority: 1,
  reason: 'Explicit interest',
  actions: [],
  citations: [],
  configChanges: [
    { field: 'engagementCriteria', value: 'Prioritize demo requests with a timeline.' },
  ],
});
const prefix = decision.slice(0, decision.indexOf(preview) + preview.length);

// Exercise the actual OpenRouter adapter. The browser releases the remaining tokens
// after it has observed the partial answer, so the assertion is independent of timing.
globalThis.fetch = Object.assign(
  async (_url: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    if (!body.stream) throw new Error('Expected a streaming inference request.');
    const stream = new ReadableStream({
      async start(controller) {
        const encoder = new TextEncoder();
        function chunk(content: string, final: boolean) {
          const data = {
            id: 'demo',
            model: 'demo/main',
            created: 1,
            choices: [
              {
                index: 0,
                delta: { role: 'assistant', content },
                finish_reason: final ? 'stop' : null,
              },
            ],
            ...(final && {
              usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30, cost: 0.00001 },
            }),
          };
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
        }
        chunk(prefix, false);
        await Bun.stdin.text();
        chunk(decision.slice(prefix.length), true);
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
  },
  { preconnect: fetch.preconnect },
);

try {
  const call = openRouterInference('fixture');
  call.quote = async () => ({
    endpoint: 'demo',
    upperBoundMicros: 100,
    maxPrice: { prompt: 1, completion: 1, request: 0 },
  });
  await processSimulationJob({ runId: process.argv[2] }, () => call);
} finally {
  await closeDb();
}
