export const X_OUT_OF_CREDITS =
  'X API credits have run out. Add credits in the X developer console.';
export const X_CONSOLE_URL = 'https://console.x.com';

/** X answers 402 to every paid call once the developer account's balance is empty. */
export function xFailure(status: number | undefined, otherwise: string) {
  return status === 402 ? X_OUT_OF_CREDITS : otherwise;
}
