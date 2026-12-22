import { z } from 'zod';

const writer = z.object({ username: z.string().optional() }).optional();
const post = z.object({ text: z.string(), author: writer, from: writer });

/** What an event says to a person. The agent reads the same event with every id it needs. */
export function readableEvent({ source, body }: { source: string; body: string }) {
  if (source === 'orbit') return { body: body.replace(/^[\w.]+, action [\da-f-]{36}\. /, '') };
  if (source !== 'external' || !body.startsWith('{')) return { body };
  try {
    const { text, author, from } = post.parse(JSON.parse(body));
    const username = (author ?? from)?.username;
    return { body: text, ...(username ? { from: `@${username}` } : {}) };
  } catch {
    return { body };
  }
}
