export function LibraryTable({
  columns,
  children,
  hasActions = true,
}: {
  columns: string[];
  children: React.ReactNode;
  hasActions?: boolean;
}) {
  return (
    <div className="library-table-wrap">
      <table className="library-table">
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column} scope="col">
                {column}
              </th>
            ))}
            {hasActions && (
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

/** What this part of the library holds, and its one action. */
export function LibraryHeading({
  title,
  description,
  action,
}: {
  title: string;
  description: React.ReactNode;
  action: React.ReactNode;
}) {
  return (
    <div className="library-heading">
      <h2 className="sr-only">{title}</h2>
      <p>{description}</p>
      {action}
    </div>
  );
}
