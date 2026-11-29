import type { UIMessage } from 'ai';

export type AdminChatMessage = UIMessage<unknown, { reply: { status: string; text: string } }>;
