import { getTableColumns, type SQL, sql } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';

/** For an insert of several rows: gives the named columns of a row that exists the new values. */
export function overwrite<T extends PgTable>(
  table: T,
  columns: (keyof T['$inferInsert'] & string)[],
) {
  const all = getTableColumns(table);
  return Object.fromEntries(
    columns.map((column) => [column, sql`excluded.${sql.identifier(all[column].name)}`]),
  ) as Record<(typeof columns)[number], SQL>;
}
