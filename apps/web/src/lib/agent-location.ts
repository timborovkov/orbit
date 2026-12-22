/** Settings that moved to another place in the workspace. Bookmarks and old links still open them. */
export function workspaceLocation(search: URLSearchParams, hash = '') {
  const tab = search.get('tab');
  const config = search.get('config');
  const access = search.get('access');
  if (search.has('run')) return { tab: 'history' };
  if (tab === 'configure' || (!tab && config)) {
    if (config === 'discovery') return { tab: 'x-channel' };
    if (config === 'models') return { tab: 'access', access: 'models' };
    return { tab: 'configure' };
  }
  if (tab === 'routines')
    return { tab: hash.includes('email.inbox') ? 'email-channel' : 'x-channel' };
  if (tab === 'access') {
    if (access === 'feeds' || hash === '#x-account' || search.has('xConnection'))
      return { tab: 'x-channel' };
    // The key and the models share a page.
    return { tab: 'access', access: access === 'openrouter' ? 'models' : access };
  }
  return { tab };
}
