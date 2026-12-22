import Link from 'next/link';

/** Said once above a list of requests rather than on each of them. */
export function SendingOffNotice() {
  return (
    <p role="status" className="sending-off-notice">
      Sending is off for every agent, so nothing can be approved right now.{' '}
      <Link href="/#sending">Turn it back on</Link>
    </p>
  );
}
