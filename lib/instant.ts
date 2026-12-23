// A point in time as n8n hands it over: n8n's date picker gives `2026-12-19T11:15:00` without a zone, an expression with
// $now or $today a date object. Only ISO 8601 text is read: JavaScript's own parser takes "05.12.2026" for 12 May.

const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

const MINUTE = 60_000;

/** The clock time the text names, as if it were UTC; null for a day or an hour that does not exist (31 February). */
function clockOf(parts: RegExpExecArray): number | null {
  const [year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0] = parts.slice(1, 7).map((part) => Number(part ?? 0));
  const clock = Date.UTC(year, month - 1, day, hour, minute, second);
  // Date.UTC rolls an impossible part over into the next one, so the time it made no longer names what was asked for.
  const same = new Date(clock);
  const asked = [year, month - 1, day, hour, minute, second];
  const made = [same.getUTCFullYear(), same.getUTCMonth(), same.getUTCDate(), same.getUTCHours(), same.getUTCMinutes(), same.getUTCSeconds()];
  if (asked.some((part, index) => part !== made[index])) return null;
  return clock + Number((parts[7] ?? '').padEnd(3, '0').slice(0, 3));
}

/** `+01:00`, `-0530` or `Z` in milliseconds ahead of UTC; null for an offset no place has. */
function writtenOffset(text: string): number | null {
  if (text === 'Z') return 0;
  const hours = Number(text.slice(1, 3));
  const minutes = Number(text.slice(-2));
  if (hours > 14 || minutes > 59) return null;
  return (text.startsWith('-') ? -1 : 1) * (hours * 60 + minutes) * MINUTE;
}

/** How far the zone's clock is ahead of UTC at that moment, in milliseconds. */
function offsetAt(at: number, zone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(at);
  const read = (type: string): number => Number(parts.find((part) => part.type === type)?.value);
  return Date.UTC(read('year'), read('month') - 1, read('day'), read('hour'), read('minute'), read('second')) - Math.floor(at / 1000) * 1000;
}

/** A Date or n8n's Luxon DateTime: both write themselves as ISO text, null when invalid. */
function isoOf(value: unknown): unknown {
  return typeof value === 'object' && value !== null && 'toJSON' in value && typeof value.toJSON === 'function' ? value.toJSON() : value;
}

/** Null for anything but an ISO 8601 date or date and time, or a date object. Without a zone it is read on the clock of `zone`. */
export function instantOf(value: unknown, zone: string): Date | null {
  const text = isoOf(value);
  const parts = typeof text === 'string' ? ISO.exec(text.trim()) : null;
  const clock = parts && clockOf(parts);
  if (!parts || clock === null) return null;
  if (parts[8]) {
    const offset = writtenOffset(parts[8]);
    return offset === null ? null : new Date(clock - offset);
  }
  const guess = clock - offsetAt(clock, zone);
  // The offset is read again at the guess: around a clock change the first one may belong to the other side.
  return new Date(clock - offsetAt(guess, zone));
}
