/** What the sender wrote, without the message they quote or a forwarded one. */
export function newEmailText(body: string) {
  const lines = body.replace(/\r\n?/g, '\n').split('\n');
  const end = lines.findIndex(
    (line, index) =>
      /^\s*>/.test(line) ||
      /^\s*-{2,}\s*(?:original|forwarded) message/i.test(line) ||
      /^\s*_{8,}\s*$/.test(line) ||
      /^-- ?$/.test(line) ||
      /^\s*from:\s.+@/i.test(line) ||
      // Clients wrap "On <date>, <name> wrote:" over up to three lines.
      (/^\s*on\s.+/i.test(line) &&
        /\bwrote:\s*$/i.test(
          lines
            .slice(index, index + 3)
            .join(' ')
            .replace(/(\bwrote:).*$/i, '$1'),
        )),
  );
  return (end < 0 ? lines : lines.slice(0, end)).join('\n').trim();
}

const command =
  /^(?:please\s+)?(?:stop|unsubscribe(?: me)?|opt[ -]?out|remove me)(?:,? please| now)?[.!\s]*$/i;

/** A limit on when, how or what about is a preference, not a request to stop. */
const limited =
  '(?!\\s+(?:until|till|before|unless|if|during|about|with|via|by|today|tomorrow|this|tonight|so\\b|on\\b|again (?:until|before)|at (?!this (?:e-?mail )?address)))';

const requests = [
  new RegExp(
    `(?<!\\b(?:if you|why|you|to)\\s)\\b(?:do not|don['’]?t|never)\\s+(?:ever\\s+)?(?:contact|e-?mail|message|write(?: to)?)\\s+(?:me|us)\\b${limited}`,
    'i',
  ),
  new RegExp(
    `(?<!\\b(?:not|don['’]?t|never|(?<!\\b(?:could|can|would|will)\\s)you|you to)\\s)\\b(?:stop|quit|cease)\\s+(?:e-?mailing|messaging|contacting|writing(?: to)?)\\s+(?:me|us)\\b${limited}`,
    'i',
  ),
  /(?<!\b(?:not|don['’]?t|never|(?<!\b(?:could|can|would|will)\s)you)\s)\b(?:remove|take|delete)\s+(?:me|us|my (?:e-?mail(?: address)?|address|name|details))\s+(?:from|off)\s+(?:your|this|the|all|any)\s+(?:\w+\s+){0,2}(?:lists?|database|records)\b/i,
  /(?<!\b(?:not|don['’]?t|never|(?<!\b(?:could|can|would|will)\s)you)\s)\bunsubscribe\s+(?:me|us)\b/i,
  /\b(?:i|we)(?:['’]d)?\s+(?:would\s+)?(?:want|wish|like)\s+to\s+(?:unsubscribe|opt[ -]?out)\b/i,
  /\bno (?:more|further) (?:e-?mails?|messages|contact)(?:,? please|\s+from you)\b/i,
  /^(?:please\s+)?(?:leave (?:me|us) alone)\b/im,
];

/**
 * Whether an email asks the agent to stop writing. Stricter than a DM's check: an email is
 * longer, quotes earlier messages and often mentions unsubscribing in its footer.
 */
export function emailOptOut(subject: string, body: string) {
  const text = newEmailText(body);
  if (command.test(subject.trim())) return true;
  // A one-word request, with a greeting, a name or a sign-off around it.
  const lines = text.split('\n').map((line) => line.trim());
  if (text.length <= 200 && lines.some((line) => command.test(line))) return true;
  const joined = text.replace(/[ \t]*\n[ \t]*(?!\n)/g, ' ');
  return requests.some((pattern) => pattern.test(joined) || pattern.test(text));
}

/**
 * The receiving server's verdict on the sender. DMARC decides when present; otherwise the
 * sender fails only when neither SPF nor DKIM passed. Null means the server did not say.
 */
export function senderAuthentication(header: string | undefined): 'pass' | 'fail' | null {
  if (!header) return null;
  const result = (method: string) =>
    new RegExp(`(?:^|[;\\s])${method}\\s*=\\s*([a-z]+)`, 'i').exec(header)?.[1].toLowerCase();
  const dmarc = result('dmarc');
  if (dmarc === 'pass') return 'pass';
  if (dmarc === 'fail') return 'fail';
  const others = [result('spf'), result('dkim')].filter((value) => value !== undefined);
  if (!others.length || others.includes('pass')) return null;
  return others.some((value) => value === 'fail' || value === 'softfail') ? 'fail' : null;
}

/** An out-of-office answer or a delivery report. Answering one starts a loop between machines. */
export function automaticEmail(headers: ReadonlyMap<string, string>) {
  return (
    /^\s*auto-replied\b/i.test(headers.get('auto-submitted') ?? '') ||
    /^\s*multipart\/report\b/i.test(headers.get('content-type') ?? '') ||
    headers.get('return-path')?.trim() === '<>'
  );
}
