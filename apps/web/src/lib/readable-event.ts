import { z } from 'zod';

const writer = z.object({ username: z.string().optional() }).optional();
const post = z.object({
  text: z.string(),
  author: writer,
  from: writer,
  postId: z.string().optional(),
  threadId: z.string().optional(),
});
/** How an email was handed over before agents had an ongoing log. Old test cases keep it. */
const earlierEmail = z.object({
  currentMessage: z.object({
    subject: z.string().optional(),
    body: z.string(),
    sender: z.string().optional(),
  }),
});
const emailHead =
  /^From: (.+)\n(?:(Warning from Orbit: .+)\n)?Subject: (.*)\nmessageId: ([\da-f-]{36})\nthreadId: ([\da-f-]{36})\n\n/;

export interface ReadableEvent {
  body: string;
  /** Who wrote it. */
  from?: string;
  /** The subject of an email. */
  subject?: string;
  /** What Orbit says about the sender. */
  warning?: string;
  /** The conversation it belongs to, and the message or post it is. */
  thread?: string;
  message?: string;
  post?: string;
}

/** Only what is there. */
function known(body: string, about: Record<string, string | undefined>): ReadableEvent {
  return { body, ...Object.fromEntries(Object.entries(about).filter(([, value]) => value)) };
}

/** What an event says to a person. The agent reads the same event with every id it needs. */
export function readableEvent({ source, body }: { source: string; body: string }): ReadableEvent {
  if (source === 'orbit') return { body: body.replace(/^[\w.]+, action [\da-f-]{36}\. /, '') };
  if (source !== 'external') return { body };
  const email = emailHead.exec(body);
  if (email) {
    const [, from, warning, subject, message, thread] = email;
    const written = body.slice(email[0].length).replace(/\n\n\[Cut here\. [^\]]+\]$/, ' …');
    return known(written, { from, warning, subject, message, thread });
  }
  if (!body.startsWith('{')) return { body };
  try {
    const json: unknown = JSON.parse(body);
    const earlier = earlierEmail.safeParse(json).data?.currentMessage;
    if (earlier) return known(earlier.body, { from: earlier.sender, subject: earlier.subject });
    const { text, author, from, postId, threadId } = post.parse(json);
    const username = (author ?? from)?.username;
    return known(text, { from: username && `@${username}`, post: postId, thread: threadId });
  } catch {
    return { body };
  }
}
