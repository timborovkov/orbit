/** A local date and time as `datetime-local` holds it. */
export function localValue(at: Date) {
  return new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
