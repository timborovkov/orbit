'use client';

import { useEffect, useRef } from 'react';

import { useParams, useSearchParams } from 'next/navigation';

/**
 * Opens what the address points at, such as one entry of a log or one piece of work, and moves
 * there. Render it after the content it may point into.
 */
export function OpenTarget() {
  const params = useParams();
  const search = useSearchParams();
  const opened = useRef('');
  useEffect(() => {
    const { hash, href } = window.location;
    // A refresh of the same address must not move the page again.
    if (opened.current === href) return;
    const target = hash && document.getElementById(decodeURIComponent(hash.slice(1)));
    if (!target) return;
    opened.current = href;
    const disclosure = target.closest('details');
    if (disclosure) disclosure.open = true;
    const landing =
      disclosure && (target === disclosure || !target.checkVisibility())
        ? (disclosure.querySelector('summary') ?? target)
        : target;
    landing.scrollIntoView({ block: 'start' });
    landing.focus({ preventScroll: true });
  }, [params, search]);
  return null;
}
