import { setGlobalPause } from '@/actions/controls';
import { SubmitButton } from '@/components/ui/submit-button';

/** Why nothing goes out, said once on a page, and the way to change it. */
export function SendingNotice() {
  return (
    <form action={setGlobalPause} className="sending-notice">
      <p role="status">
        <strong>Sending is off.</strong> Agents keep working, but nothing goes out or can be
        approved.
      </p>
      <input type="hidden" name="paused" value="false" />
      <SubmitButton size="sm" variant="outline" pendingLabel="Resuming…">
        Resume sending
      </SubmitButton>
    </form>
  );
}
