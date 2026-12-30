import Form from 'next/form';

import { Search } from 'lucide-react';

import { Input } from '@/components/ui/input';

/** Finds rows of a list. The words stay in the address, so a result can be shared and reloaded. */
export function ListSearch({
  action,
  label,
  query,
  children,
}: {
  action: string;
  label: string;
  query: string;
  /** Hidden fields that must survive a search. */
  children?: React.ReactNode;
}) {
  return (
    <Form action={action} role="search" className="list-search">
      <Search size={16} aria-hidden="true" />
      <Input
        key={query}
        type="search"
        name="q"
        defaultValue={query}
        maxLength={200}
        aria-label={label}
        placeholder={label}
      />
      {children}
    </Form>
  );
}
