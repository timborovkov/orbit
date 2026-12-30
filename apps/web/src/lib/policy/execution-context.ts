/** How a session authorises external side effects. */
export type ExecutionContext = 'standard' | 'replay';

/** Replay (and any future fixture modes) never leave the mock boundary. */
export function isReplayExecution(context: ExecutionContext): boolean {
  return context === 'replay';
}
