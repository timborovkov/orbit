'use client';

import { useState } from 'react';

import { Button } from '@/components/ui/button';

export function CopyOptInMessage({ message }: { message: string }) {
  const [status, setStatus] = useState('');

  async function copy() {
    try {
      await navigator.clipboard.writeText(message);
      setStatus('Copied');
    } catch {
      setStatus('Select and copy the message text.');
    }
  }

  return (
    <div className="space-y-2">
      <blockquote className="approvals-preview select-text">{message}</blockquote>
      <div className="people-control-row">
        <Button type="button" variant="outline" onClick={copy}>
          Copy private opt-in message
        </Button>
        <span className="muted" role="status">
          {status}
        </span>
      </div>
    </div>
  );
}
