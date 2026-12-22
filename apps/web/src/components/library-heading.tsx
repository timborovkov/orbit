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
