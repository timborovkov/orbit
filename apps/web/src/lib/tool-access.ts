import { z } from 'zod';

export const stageLabels = {
  evaluator: 'Deciding whether to act',
  main: 'Writing and acting',
} as const;
export const channelLabels = {
  admin_chat: 'Admin chat',
  email: 'Email',
  x: 'X',
  x_dm: 'X direct messages',
  playground: 'Tries',
  replay: 'Evaluation replay',
} as const;
export const flowLabels = {
  admin_chat: 'Admin chat',
  introductions: 'Introductions',
  replies: 'Replies',
  discovery: 'Finding conversations',
  publication: 'Original posts',
  follow_up: 'Follow-ups',
  playground: 'Tries',
  replay: 'Evaluation replay',
} as const;

export type ToolStage = keyof typeof stageLabels;
export type ToolFlow = keyof typeof flowLabels;
export interface ToolContext {
  replay?: boolean;
  introductionWork?: boolean;
  stage?: ToolStage;
  channel?: string;
  flow?: ToolFlow;
}

export const toolExceptionSchema = z
  .strictObject({
    tool: z.string().trim().min(1).max(300),
    stage: z
      .enum(Object.keys(stageLabels) as [keyof typeof stageLabels, ...(keyof typeof stageLabels)[]])
      .optional(),
    channel: z
      .enum(
        Object.keys(channelLabels) as [
          keyof typeof channelLabels,
          ...(keyof typeof channelLabels)[],
        ],
      )
      .optional(),
    flow: z
      .enum(Object.keys(flowLabels) as [keyof typeof flowLabels, ...(keyof typeof flowLabels)[]])
      .optional(),
  })
  .refine(
    (rule) => Boolean(rule.stage || rule.channel || rule.flow),
    'Choose where the tool should be blocked.',
  );
export type ToolException = z.infer<typeof toolExceptionSchema>;

export function matchingException(
  rules: readonly ToolException[],
  tool: string,
  context: ToolContext,
) {
  return rules.find(
    (rule) =>
      rule.tool === tool &&
      (!rule.stage || rule.stage === context.stage) &&
      (!rule.channel ||
        rule.channel === context.channel ||
        (rule.channel === 'replay' && context.replay)) &&
      (!rule.flow ||
        rule.flow === context.flow ||
        (rule.flow === 'replay' && context.replay) ||
        (rule.flow === 'introductions' && context.introductionWork)),
  );
}

export function defaultToolFlow(origin?: string): ToolFlow {
  if (
    origin === 'admin_chat' ||
    origin === 'playground' ||
    origin === 'replay' ||
    origin === 'discovery'
  )
    return origin;
  return 'replies';
}

export function describeException(rule: ToolException) {
  return [
    rule.flow && flowLabels[rule.flow],
    rule.channel && channelLabels[rule.channel],
    rule.stage && stageLabels[rule.stage],
  ]
    .filter(Boolean)
    .join(' · ');
}

export const toolDefaultsSchema = z.object({
  grant: z.array(z.string().min(1).max(300)).max(250),
  remove: z.array(z.string().min(1).max(300)).max(250),
  exceptions: z.array(toolExceptionSchema).max(250),
  removeExceptions: z.array(toolExceptionSchema).max(250),
});
export type ToolDefaults = z.infer<typeof toolDefaultsSchema>;
export const emptyToolDefaults: ToolDefaults = {
  grant: [],
  remove: [],
  exceptions: [],
  removeExceptions: [],
};

export function exceptionKey(rule: ToolException) {
  return JSON.stringify([rule.tool, rule.channel, rule.stage, rule.flow]);
}

export function resolveStartingAccess(workspace: ToolDefaults, template: ToolDefaults) {
  const grants = new Set([...workspace.grant, ...template.grant]);
  for (const id of template.remove) grants.delete(id);
  const exclusions = new Map(workspace.exceptions.map((rule) => [exceptionKey(rule), rule]));
  for (const rule of template.removeExceptions) exclusions.delete(exceptionKey(rule));
  for (const rule of template.exceptions) exclusions.set(exceptionKey(rule), rule);
  return { enabledTools: [...grants], toolExceptions: [...exclusions.values()] };
}
