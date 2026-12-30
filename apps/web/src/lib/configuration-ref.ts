export interface VersionSummary {
  id: string;
  agentId: string;
  version: number;
  name: string;
  tags: string[];
}

export function refChoices(
  versions: VersionSummary[],
  descriptive = false,
  reviewed: string[] = [],
) {
  const choices = [
    ...versions.flatMap((v) =>
      v.tags.map((tag) => ({ value: v.id + ':' + tag, label: tag + ' (v' + v.version + ')' })),
    ),
    ...versions.map((v) => ({
      value: v.id,
      label: descriptive ? `Version ${v.version} · ${v.name}` : `Version ${v.version}`,
    })),
  ];
  const byId = new Map(versions.map((v) => [v.id, v]));
  const known = new Set(choices.map((c) => c.value));
  for (const value of reviewed) {
    const [id, tag] = value.split(':');
    if (!tag || known.has(value)) continue;
    const version = byId.get(id);
    if (!version) continue;
    known.add(value);
    choices.unshift({ value, label: `${tag} (v${version.version})` });
  }
  return choices;
}
