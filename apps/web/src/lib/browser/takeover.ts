import { z } from 'zod';

const takeoverKeys = [
  'Enter',
  'Tab',
  'Escape',
  'Backspace',
  'Delete',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
] as const;

/** An administrator's input during takeover, in page coordinates of the 1280×900 viewport. */
export const takeoverInputSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('click'), x: z.number().finite(), y: z.number().finite() }),
  z.object({ type: z.literal('type'), text: z.string().min(1).max(500) }),
  z.object({ type: z.literal('key'), key: z.enum(takeoverKeys) }),
  z.object({ type: z.literal('scroll'), dy: z.number().finite().min(-3000).max(3000) }),
  z.object({ type: z.literal('goto'), url: z.string().max(2048) }),
]);
export type TakeoverInput = z.infer<typeof takeoverInputSchema>;

export const takeoverStartSchema = z.object({
  /** x, reddit or one of the agent's added domains. */
  site: z.string().trim().min(1).max(253),
  admin: z.string().max(320),
});

export const browserViewport = { width: 1280, height: 900 };
