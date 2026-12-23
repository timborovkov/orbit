import Link from 'next/link';

import { Button } from '@/components/ui/button';

/** The way to newer and older rows, only where there are any. */
export function ListPages({
  label,
  page,
  more,
  href,
}: {
  label: string;
  page: number;
  more: boolean;
  href: (page: number) => string;
}) {
  if (page <= 1 && !more) return null;
  return (
    <nav className="list-pages" aria-label={label}>
      {page > 1 && (
        <Button variant="outline" size="sm" asChild>
          <Link href={href(page - 1)}>Newer</Link>
        </Button>
      )}
      {more && (
        <Button variant="outline" size="sm" asChild>
          <Link href={href(page + 1)}>Older</Link>
        </Button>
      )}
    </nav>
  );
}
