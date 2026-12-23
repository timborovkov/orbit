const uuid = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g;

const whole: Record<string, string> = {
  'people.contact.add': 'Added a way to reach someone',
  'people.contact.remove': 'Removed a way to reach someone',
};

/** The names the records use, and what the screens call the same thing. */
const words: [RegExp, string][] = [
  [/^Created shadow agent: (.+) \(.*\)$/, 'Created the agent $1'],
  [/^Saved configuration v(\d+) for (.+)$/, 'Saved version $1 of $2'],
  [/ in configuration v\d+$/, ''],
  [/^Changed (.+) lifecycle to shadow$/, 'Set $1 to Practice'],
  [/^Changed (.+) lifecycle to active$/, 'Set $1 to Live'],
  [/^Changed (.+) lifecycle to paused$/, 'Paused $1'],
  [/^(Created|Updated|Deleted) MCP connection /, '$1 the connected tools '],
  [/MCP attachments and tool grants/, 'connected tools'],
  [/skill attachments/, 'skills'],
  [/^(Enabled|Disabled) people\.introduce /, '$1 introductions '],
  [/OpenRouter credential/, 'own model key'],
  [/^(Updated skill .+) to v\d+$/, '$1'],
  [/^Knowledge storage cleanup required: .+$/, 'A deleted document still has a stored file'],
  [/^Picture storage cleanup required: .+$/, 'A removed picture still has a stored file'],
];

/** One change of the workspace as a sentence: agents by name, no ids. */
export function readableChange(record: string, agents: ReadonlyMap<string, string>) {
  if (whole[record]) return whole[record];
  let text = record.replace(uuid, (id) => agents.get(id) ?? '');
  text = text.replaceAll(/\(\s*\)/g, '').replaceAll(/\bagent (?=\S)/g, (match, at: number) =>
    // "for agent John" says no more than "for John".
    [...agents.values()].some((name) => text.startsWith(name, at + match.length)) ? '' : match,
  );
  for (const [pattern, plain] of words) text = text.replace(pattern, plain);
  return text
    .replaceAll(/\s+/g, ' ')
    .replaceAll(/\s+([,.):])/g, '$1')
    .trim();
}
