interface WorkspaceLocation {
  tab: string | null;
  access?: string | null;
  routine?: string;
}

const routineHash = /^#routine-(.+?)(?:-heading)?$/;

/** Settings that moved to another place in the workspace. Bookmarks and old links still open them. */
export function workspaceLocation(search: URLSearchParams, hash = ''): WorkspaceLocation {
  const tab = search.get('tab');
  const config = search.get('config');
  const access = search.get('access');
  if (search.has('run')) return { tab: 'history' };
  if (tab === 'configure' || (!tab && config)) {
    if (config === 'discovery') return { tab: 'routines', routine: 'x.discovery' };
    if (config === 'models') return { tab: 'access', access: 'models' };
    return { tab: 'configure' };
  }
  const named = hash === '#following-strategy' ? 'x.following' : routineHash.exec(hash)?.[1];
  if (tab === 'routines') return { tab, routine: named ?? search.get('routine') ?? undefined };
  // Each channel page used to hold the settings of its routines.
  if (named && (tab === 'x-channel' || tab === 'email-channel'))
    return { tab: 'routines', routine: named };
  if (tab === 'follow-ups') return { tab: 'schedules' };
  if (tab === 'access') {
    if (access === 'feeds') return { tab: 'routines', routine: 'timeline' };
    if (hash === '#x-account' || search.has('xConnection')) return { tab: 'x-channel' };
    // The key and the models share a page.
    return { tab: 'access', access: access === 'openrouter' ? 'models' : access };
  }
  return { tab };
}
