import Link from 'next/link';

import { ArrowRight, TriangleAlert } from 'lucide-react';

export interface Attention {
  id: string;
  /** What is wrong, as a sentence. */
  text: string;
  /** What the link does about it. */
  action: string;
  href: string;
}

/** Something to repair, as a line that leads to where it is repaired. */
export function AttentionRow({ text, action, href }: Omit<Attention, 'id'>) {
  return (
    <Link className="attention-row" href={href}>
      <TriangleAlert size={16} aria-hidden="true" />
      <span>{text}</span>
      <strong>
        {action}
        <ArrowRight size={14} aria-hidden="true" />
      </strong>
    </Link>
  );
}
