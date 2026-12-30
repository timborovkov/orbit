/** Does the work one item at a time, for writes whose order and locks matter. */
export function inOrder<T, R>(items: readonly T[], work: (item: T) => Promise<R>) {
  return items.reduce<Promise<R[]>>(
    (earlier, item) => earlier.then((results) => work(item).then((result) => [...results, result])),
    Promise.resolve([]),
  );
}
