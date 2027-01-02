/** The only date formatter: screens never format dates themselves. A date that cannot be read shows as "unknown". */
const UNKNOWN = "unknown";

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const format = (formatter: Intl.DateTimeFormat, iso: string) => {
  const time = new Date(iso);
  return Number.isNaN(time.getTime()) ? UNKNOWN : formatter.format(time);
};

/** The date and the time to the minute, in the reader's own time zone. */
export const formatDateTime = (iso: string) => format(dateTime, iso);

const clock = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
/** The time to the minute, with the date only if that is not today, in the reader's own time zone. */
export const formatClock = (iso: string, now = Date.now()) => (formatDate(iso) === formatDate(new Date(now).toISOString()) ? format(clock, iso) : formatDateTime(iso));

/** The date alone, in the reader's own time zone. Never cut it out of the ISO text: that is the date in UTC. */
export const formatDate = (iso: string) => format(date, iso);

/** How long ago, in one short unit: "now", "5m", "3h", "2d". */
export function relativeTime(iso: string, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (Number.isNaN(seconds)) return UNKNOWN;
  if (seconds < 45) return "now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

/** The same inside a sentence: "just now", "5m ago". */
export function ago(iso: string, now?: number): string {
  const age = relativeTime(iso, now);
  if (age === UNKNOWN) return "at an unknown time";
  return age === "now" ? "just now" : `${age} ago`;
}
