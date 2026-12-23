import { z } from 'zod';

const photo = z.object({
  media_key: z.string(),
  type: z.literal('photo'),
  url: z.url(),
  alt_text: z.string().max(1000).optional(),
});
/** What `postMedia` found, read back from a stored post. */
export const storedPostMedia = z.object({
  images: z
    .array(
      z.object({
        url: z.string().regex(/^https:\/\/pbs\.twimg\.com\/media\//),
        alt: z.string().optional(),
      }),
    )
    .max(4),
  destinations: z.array(z.string()).max(8),
});
const links = z.array(z.object({ expanded_url: z.string().optional() }));
export function postMedia(
  post: { attachments?: { media_keys?: string[] }; entities?: { urls?: unknown[] } },
  expanded?: unknown[],
) {
  const keys = new Set(post.attachments?.media_keys ?? []);
  const images = (expanded ?? [])
    .flatMap((raw) => {
      const item = photo.safeParse(raw).data;
      if (!item || !keys.has(item.media_key)) return [];
      const url = new URL(item.url);
      return url.origin === 'https://pbs.twimg.com' &&
        !url.username &&
        !url.password &&
        url.pathname.startsWith('/media/')
        ? [{ url: url.href, alt: item.alt_text }]
        : [];
    })
    .slice(0, 4);
  const destinations = (links.safeParse(post.entities?.urls).data ?? [])
    .flatMap((link) => {
      const url = link.expanded_url;
      return url && url.length <= 2048 && /^https?:\/\//i.test(url) ? [url] : [];
    })
    .slice(0, 8);
  return images.length || destinations.length ? { images, destinations } : undefined;
}
