/** Parse list fields from a form (one entry per repeated name, or newline-delimited). */
export function listValuesFromForm(form: FormData, name: string, max = 20): string[] {
  const values = form
    .getAll(name)
    .flatMap((value) => (typeof value === 'string' ? value.split('\n') : []))
    .map((value) => value.trim())
    .filter(Boolean);
  return [...new Set(values)].slice(0, max);
}

export type FormValues = [name: string, value: string][];

/** The saved values with some fields replaced by what a form now holds. */
export function withChanges(values: FormValues, owned: readonly string[], changes?: FormData) {
  const form = new FormData();
  const replaced = new Set(owned);
  for (const [name, value] of values) if (!replaced.has(name)) form.append(name, value);
  changes?.forEach((value, name) => form.append(name, value));
  return form;
}
