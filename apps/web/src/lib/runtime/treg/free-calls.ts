export type OnTregCost = (charge: string | null, callId: string | null) => Promise<void>;

export class TregLimitError extends Error {}

/** Treg refused before doing any work: the free calls are used up, or it offers none here. */
function noFreeCall(response: Response) {
  return (
    response.status === 429 ||
    Boolean(response.headers.get('X-Treg-Error-Code')?.startsWith('sponsored_'))
  );
}

function chargeOf(response: Response, free: boolean) {
  const charge = response.headers.get('X-Treg-Cost-Micro');
  if (charge !== null) return charge;
  const refused =
    response.status >= 400 && response.status < 500 && ![409, 410].includes(response.status);
  return free || refused ? '0' : null;
}

/**
 * Treg serves some endpoints free under a `:free` ID, up to a daily limit for the whole team, and
 * never charges for such a call. Only its refusal leads to the paid endpoint: after any other
 * failure the answer may exist, and paying for it again is not worth the risk.
 */
export async function callFreeFirst(
  endpoint: string,
  offersFree: boolean,
  ceiling: number | null,
  send: (endpoint: string, free: boolean) => Promise<Response>,
  onCost?: OnTregCost,
) {
  if (offersFree) {
    let response: Response;
    try {
      response = await send(endpoint + ':free', true);
    } catch (error) {
      await onCost?.('0', null);
      throw error;
    }
    if (!noFreeCall(response)) return { response, charge: chargeOf(response, true) };
    await response.body?.cancel();
  }
  if (ceiling === 0) {
    await onCost?.('0', null);
    throw new TregLimitError(
      'Treg has no free calls left for this lookup now, and the Treg spending limit is reached.',
    );
  }
  const response = await send(endpoint, false);
  return { response, charge: chargeOf(response, false) };
}
