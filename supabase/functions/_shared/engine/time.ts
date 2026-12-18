// Calendar and clock rules. Instants are epoch milliseconds or ISO strings (UTC);
// calendar days are 'YYYY-MM-DD' strings in the family's time zone.

export const HOUR = 3_600_000;

/** The family's time zone. Set from the settings table before anything is worked out. */
let familyZone = "America/Chicago";
export const setTimezone = (tz: string) => { familyZone = tz; };

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string) {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    formatters.set(tz, f);
  }
  return f;
}

function wallClock(ms: number, tz: string) {
  const p: Record<string, string> = {};
  for (const part of formatter(tz).formatToParts(ms)) p[part.type] = part.value;
  return p;
}

/** How far the zone's wall clock is ahead of UTC at this instant. */
function offsetAt(ms: number, tz: string) {
  const p = wallClock(ms, tz);
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

export function localDate(at: number | string, tz = familyZone): string {
  const p = wallClock(typeof at === "string" ? Date.parse(at) : at, tz);
  return `${p.year}-${p.month}-${p.day}`;
}

/** "8:00 pm" */
export function clockTime(at: number | string, tz = familyZone): string {
  const p = wallClock(typeof at === "string" ? Date.parse(at) : at, tz);
  return `${+p.hour % 12 || 12}:${p.minute} ${+p.hour < 12 ? "am" : "pm"}`;
}

/** Whether a moment falls between two wall-clock times, which may span midnight. */
export function inQuietHours(at: number, start: string, end: string, tz = familyZone): boolean {
  const p = wallClock(at, tz);
  const t = `${p.hour}:${p.minute}`, from = start.slice(0, 5), to = end.slice(0, 5);
  return from <= to ? t >= from && t < to : t >= from || t < to;
}

/** The instant a wall-clock time happens. A time skipped by daylight saving moves an hour later. */
export function localToUtc(date: string, time: string, tz = familyZone): number {
  const wall = Date.parse(`${date}T${time.slice(0, 5)}:00Z`);
  const before = offsetAt(wall - 12 * HOUR, tz);
  const after = offsetAt(wall + 12 * HOUR, tz);
  const first = wall - before;
  if (before === after || offsetAt(first, tz) === before) return first;
  const second = wall - after;
  return offsetAt(second, tz) === after ? second : first;
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 24 * HOUR).toISOString().slice(0, 10);
}

/** 0 = Sunday … 6 = Saturday */
export function weekday(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

/** Weeks run Monday to Sunday. */
export function mondayOf(date: string): string {
  return addDays(date, -((weekday(date) + 6) % 7));
}

export function endOfLocalDay(date: string, tz = familyZone): number {
  return localToUtc(addDays(date, 1), "00:00", tz);
}

export interface PeriodDates { start_date: string; end_date: string; payday: string }

/** 1st–14th is paid on the 15th; 15th–month end is paid on the 1st of the next month. */
export function periodFor(date: string): PeriodDates {
  const month = date.slice(0, 7);
  if (+date.slice(8) <= 14) {
    return { start_date: `${month}-01`, end_date: `${month}-14`, payday: `${month}-15` };
  }
  const nextFirst = addDays(`${month}-28`, 4).slice(0, 7) + "-01";
  return { start_date: `${month}-15`, end_date: addDays(nextFirst, -1), payday: nextFirst };
}
