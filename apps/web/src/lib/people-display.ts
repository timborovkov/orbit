const relevanceLimit = 140;

/** An account seen only by its number has no name a reader would know. */
export function personTitle(name: string): string {
  return /^\d{5,}$/.test(name) ? 'Someone on X' : name;
}

export function relevanceSnippet(value: string | null | undefined): string | null {
  const text = value?.replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const characters = Array.from(text);
  return characters.length > relevanceLimit
    ? `${characters
        .slice(0, relevanceLimit - 1)
        .join('')
        .trimEnd()}…`
    : text;
}
