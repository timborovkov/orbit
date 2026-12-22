import { z } from 'zod';

export const browserViewport = { width: 1280, height: 900 };

const x = z.number().min(0).max(browserViewport.width);
const y = z.number().min(0).max(browserViewport.height);
const delta = z.number().min(-5000).max(5000);
const key =
  /^(?:Control\+)?(?:Alt\+)?(?:Shift\+)?(?:Enter|Tab|Escape|Backspace|Delete|Home|End|PageUp|PageDown|Arrow(?:Up|Down|Left|Right)|F\d{1,2}|[a-z0-9])$/;

/** An administrator's input during takeover, in page coordinates of the browser's viewport. */
const takeoverEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('move'), x, y }),
  z.object({
    type: z.enum(['down', 'up']),
    x,
    y,
    button: z.enum(['left', 'middle']),
    clicks: z.int().min(1).max(3),
  }),
  z.object({ type: z.literal('wheel'), x, y, dx: delta, dy: delta }),
  z.object({ type: z.literal('text'), text: z.string().min(1).max(10_000) }),
  z.object({ type: z.literal('key'), key: z.string().regex(key) }),
  z.object({ type: z.literal('copy') }),
  z.object({ type: z.literal('open'), address: z.string().trim().min(1).max(2048) }),
  z.object({ type: z.enum(['back', 'forward', 'reload']) }),
  z.object({ type: z.enum(['select-tab', 'close-tab']), tab: z.int().positive() }),
]);
export type TakeoverEvent = z.infer<typeof takeoverEventSchema>;

export const takeoverInputSchema = z.object({
  events: z.array(takeoverEventSchema).min(1).max(100),
});

/** What the page answers to input: the pointer's shape there, and text a copy selected. */
export type TakeoverReply = { cursor?: string; copied?: string };

export type BrowserTabState = { id: number; url: string; title: string; active: boolean };
export type BrowserLiveStatus = {
  session: {
    purpose: string;
    site: string;
    tabs: BrowserTabState[];
    back: boolean;
    forward: boolean;
  } | null;
};

/** The page an address bar entry means: a URL, a bare domain, or a web search. */
export function addressUrl(address: string) {
  const text = address.trim();
  if (/^https?:\/\/\S+$/i.test(text)) return text;
  if (/^[^\s/:?#]+\.[^\s/:?#.]+(?:[:/?#]\S*)?$/.test(text)) return `https://${text}`;
  return `https://duckduckgo.com/?q=${encodeURIComponent(text)}`;
}

export const takeoverStartSchema = z.object({
  /** x, reddit or one of the agent's added domains. */
  site: z.string().trim().min(1).max(253),
  admin: z.string().max(320),
});
