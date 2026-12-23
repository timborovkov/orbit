/** Which agents use something, by name. */
export function usedBy(agents: readonly { name: string }[]) {
  if (!agents.length) return 'No agent uses it';
  const [first, second, ...rest] = agents.map(({ name }) => name);
  if (!second) return `Used by ${first}`;
  if (!rest.length) return `Used by ${first} and ${second}`;
  return `Used by ${first}, ${second} and ${rest.length} more`;
}

export const searchText = (value: string | string[] | undefined) =>
  typeof value === 'string' ? value.trim().slice(0, 200) : '';

/** Whether every word of the search is somewhere in the texts. */
export function matchesQuery(query: string, texts: readonly string[]) {
  const text = texts.join(' ').toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

/** The name of a tool on another server as words: `search_docs` is "Search docs". */
export function toolWords(name: string) {
  const text = name
    .replaceAll(/([a-z\d])([A-Z])/g, '$1 $2')
    .replaceAll(/[._:-]+/g, ' ')
    .trim()
    .toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The first tools by name and how many more there are. */
export function toolList(names: readonly string[]) {
  const shown = names.slice(0, 3).map(toolWords);
  return names.length > 3 ? `${shown.join(', ')} and ${names.length - 3} more` : shown.join(', ');
}

export const counted = (count: number, thing: string) =>
  `${count} ${thing}${count === 1 ? '' : 's'}`;
