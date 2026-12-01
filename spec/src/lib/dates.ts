/** Date helpers operating on ISO calendar dates ("YYYY-MM-DD") in UTC. */

export const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function toDate(iso: string): Date {
  return new Date(`${iso}T00:00:00Z`);
}

export function toIso(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function addDays(iso: string, n: number): string {
  const d = toDate(iso);
  d.setUTCDate(d.getUTCDate() + n);
  return toIso(d);
}

/** 0 = Sunday … 6 = Saturday */
export function weekday(iso: string): number {
  return toDate(iso).getUTCDay();
}

export function isValidIsoDate(iso: string): boolean {
  return ISO_DATE.test(iso) && toIso(toDate(iso)) === iso;
}

/** Inclusive count of Mon–Fri days between start and end. */
export function businessDays(start: string, end: string): number {
  if (end < start) return 0;
  let n = 0;
  for (let d = start; d <= end; d = addDays(d, 1)) {
    const w = weekday(d);
    if (w !== 0 && w !== 6) n++;
  }
  return n;
}

const DAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** Next occurrence of a weekday strictly after `today`. */
export function nextWeekday(today: string, day: number): string {
  let d = addDays(today, 1);
  while (weekday(d) !== day) d = addDays(d, 1);
  return d;
}

/** Monday of next week (the first Monday strictly after `today`). */
export function nextWeekMonday(today: string): string {
  return nextWeekday(today, 1);
}

export function dayIndex(name: string): number {
  return DAY_NAMES.indexOf(name.toLowerCase());
}

export function formatRange(start: string, end: string): string {
  const fmt = (iso: string) =>
    toDate(iso).toLocaleDateString("en-US", {
      weekday: "short",
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    });
  return start === end ? fmt(start) : `${fmt(start)} – ${fmt(end)}`;
}

/** Previous calendar month relative to `today`, e.g. 2026-12-01 → 2026-11-01..2026-11-30. */
export function lastMonth(today: string): { start: string; end: string } {
  const d = toDate(today);
  const start = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
  const end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 0));
  return { start: toIso(start), end: toIso(end) };
}

/** Current calendar month to date. */
export function thisMonth(today: string): { start: string; end: string } {
  return { start: `${today.slice(0, 7)}-01`, end: today };
}

export function todayIso(): string {
  return toIso(new Date());
}
