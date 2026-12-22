'use client';

import { useSyncExternalStore } from 'react';

import { Monitor, Moon, Sun } from 'lucide-react';

export const themes = [
  { value: 'light', label: 'Light', Icon: Sun },
  { value: 'dark', label: 'Dark', Icon: Moon },
  { value: 'auto', label: 'Auto', Icon: Monitor },
] as const;
function subscribe(onChange: () => void) {
  window.addEventListener('orbit-theme-change', onChange);
  window.addEventListener('storage', onChange);
  return () => {
    window.removeEventListener('orbit-theme-change', onChange);
    window.removeEventListener('storage', onChange);
  };
}
function snapshot() {
  return document.documentElement.dataset.theme ?? 'auto';
}
function setTheme(value: string) {
  document.documentElement.dataset.theme = value;
  try {
    localStorage.setItem('orbit-theme', value);
  } catch {
    /* Storage is optional. */
  }
  window.dispatchEvent(new Event('orbit-theme-change'));
}
export function useTheme() {
  const theme = useSyncExternalStore(subscribe, snapshot, () => 'auto');
  return { theme, setTheme };
}
