'use client';

import { useEffect, useRef, useState } from 'react';

import { useRouter } from 'next/navigation';

/**
 * Asks before the page is left while something on it is not saved: by a link, by going back, or
 * by closing the tab, where the browser asks in its own words. A stable function is asked at that
 * moment.
 */
export function useLeaveGuard(unsaved: boolean | (() => boolean)) {
  const router = useRouter();
  const [next, setNext] = useState<{ go: () => void } | null>(null);
  const allowed = useRef(false);

  useEffect(() => {
    if (!unsaved) return;
    allowed.current = false;
    const loses = () => unsaved === true || unsaved();
    const unload = (event: BeforeUnloadEvent) => {
      if (loses()) event.preventDefault();
    };
    const click = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest('a') : null;
      if (
        event.defaultPrevented ||
        !link?.href ||
        event.button ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        link.hasAttribute('download') ||
        (link.target && link.target !== '_self')
      )
        return;
      const { origin, pathname, search, hash } = new URL(link.href);
      const here = window.location;
      if (origin !== here.origin || (pathname === here.pathname && search === here.search)) return;
      if (!loses()) return;
      event.preventDefault();
      setNext({
        go: () => {
          router.push(pathname + search + hash);
        },
      });
    };
    const back = (event: NavigateEvent) => {
      // Another guard on the page may have asked already.
      if (
        event.defaultPrevented ||
        allowed.current ||
        event.navigationType !== 'traverse' ||
        !event.cancelable
      )
        return;
      if (!loses()) return;
      event.preventDefault();
      const { key } = event.destination;
      setNext({
        go: () => {
          window.navigation.traverseTo(key);
        },
      });
    };
    // Some browsers cannot stop a step back. There the text is lost, as on any other page.
    const history = 'navigation' in window ? window.navigation : undefined;
    window.addEventListener('beforeunload', unload);
    window.addEventListener('click', click, { capture: true });
    history?.addEventListener('navigate', back);
    return () => {
      window.removeEventListener('beforeunload', unload);
      window.removeEventListener('click', click, { capture: true });
      history?.removeEventListener('navigate', back);
    };
  }, [unsaved, router]);

  return {
    /** Does it at once when nothing would be lost, and otherwise after the reader agrees. */
    request(go: () => void) {
      if (typeof unsaved === 'function' ? unsaved() : unsaved) setNext({ go });
      else go();
    },
    dialog: {
      open: next !== null,
      onKeep: () => {
        setNext(null);
      },
      onDiscard: () => {
        allowed.current = true;
        setNext(null);
        next?.go();
      },
    },
  };
}
