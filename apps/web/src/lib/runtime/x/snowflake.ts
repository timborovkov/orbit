/** Compare X snowflake ids as decimal strings without Number precision loss. */
export function compareSnowflake(a: string, b: string): number {
  const left = a.replace(/^0+/, '') || '0';
  const right = b.replace(/^0+/, '') || '0';
  if (left.length !== right.length) return left.length < right.length ? -1 : 1;
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Creation time in epoch milliseconds encoded in an X snowflake id. */
export function snowflakeTime(id: string): number {
  return 1288834974657 + Number(BigInt(id) >> BigInt(22));
}
