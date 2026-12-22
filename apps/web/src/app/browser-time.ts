export const formatBrowserTime = (value: Date) =>
  value.toLocaleString('en-GB', { timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'short' }) +
  ' UTC';
