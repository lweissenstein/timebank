import { eachDay, endOfMonth, MS_PER_MINUTE, startOfMonth, toISODate, type ISODate } from './dates';
import type { Ledger } from './ledger';
import type { Profile, Session } from './types';
import { sessionWorkMs } from './worktime';

/**
 * One row of an employer timesheet: clock-in, one lunch break, clock-out.
 * Several breaks are merged into one break of the same total length, so that
 * "clock-out − clock-in − break" equals the worked time.
 */
export interface TimesheetRow {
  date: ISODate;
  /** Minutes since midnight, null on days without work. */
  clockIn: number | null;
  breakStart: number | null;
  breakEnd: number | null;
  clockOut: number | null;
  /** Worked minutes (clock-out − clock-in − break). */
  workedMinutes: number;
  /** What was worked on, e.g. "Project Bob - Development / xrcodes-App - Doku". */
  note: string;
  /** Set when several breaks were merged, e.g. "12:30–13:00, 15:00–15:15". */
  mergedBreaks?: string;
  /** Vacation, sick leave or holiday on this day. */
  absence?: string;
}

export interface TimesheetLabels {
  vacation: string;
  sick: string;
  holiday: string;
}

function minutesOfDay(ms: number, day: ISODate): number {
  const d = new Date(ms);
  const sameDay = toISODate(d) === day;
  return sameDay ? Math.round((d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60)) : 24 * 60;
}

export function formatClock(minutes: number | null): string {
  if (minutes === null) return '';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Builds the timesheet row of one day from the day's sessions in counting areas. */
export function timesheetDay(
  day: ISODate,
  sessions: Session[],
  profile: Profile,
  now: number,
): Omit<TimesheetRow, 'absence'> {
  const counting = new Set(profile.areas.filter((a) => a.countsAsWork).map((a) => a.id));
  const list = sessions
    .filter((s) => !s.deleted && s.end !== null && counting.has(s.areaId) && toISODate(new Date(s.start)) === day)
    .sort((a, b) => a.start - b.start);
  const empty = { date: day, clockIn: null, breakStart: null, breakEnd: null, clockOut: null, workedMinutes: 0, note: '' };
  if (list.length === 0) return empty;

  const clockIn = minutesOfDay(list[0].start, day);
  const clockOut = minutesOfDay(Math.max(...list.map((s) => s.end!)), day);
  const worked = Math.round(list.reduce((sum, s) => sum + sessionWorkMs(s, now), 0) / MS_PER_MINUTE);
  const breakTotal = Math.max(0, clockOut - clockIn - worked);

  // Gaps between sessions (overlaps merged).
  const gaps: { start: number; end: number }[] = [];
  let lastEnd = list[0].end!;
  for (const s of list.slice(1)) {
    if (s.start > lastEnd) gaps.push({ start: minutesOfDay(lastEnd, day), end: minutesOfDay(s.start, day) });
    lastEnd = Math.max(lastEnd, s.end!);
  }

  let breakStart: number | null = null;
  let breakEnd: number | null = null;
  let mergedBreaks: string | undefined;
  if (breakTotal > 0) {
    const realGaps = gaps.filter((g) => g.end > g.start);
    const longest = realGaps.reduce<{ start: number; end: number } | null>((best, g) => (!best || g.end - g.start > best.end - best.start ? g : best), null);
    // Place the (merged) break at the longest gap, otherwise in the middle of the day.
    breakStart = longest ? longest.start : clockIn + Math.round((clockOut - clockIn - breakTotal) / 2);
    breakStart = Math.min(Math.max(breakStart, clockIn), clockOut - breakTotal);
    breakEnd = breakStart + breakTotal;
    // Note the real breaks whenever the single break in the sheet is not one of them.
    const gapSum = realGaps.reduce((sum, g) => sum + g.end - g.start, 0);
    const exact = realGaps.length === 1 && gapSum === breakTotal;
    if (!exact) {
      const listed = realGaps.map((g) => `${formatClock(g.start)}–${formatClock(g.end)}`);
      const rest = breakTotal - gapSum;
      if (rest > 0) listed.push(`${rest} min`);
      mergedBreaks = listed.join(', ');
    }
  }

  // Unique "Area - Category" in order of first occurrence.
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const s of list) {
    const area = profile.areas.find((a) => a.id === s.areaId);
    const label = `${area?.name ?? s.areaId} - ${area?.categories.find((c) => c.id === s.categoryId)?.name ?? s.categoryId}`;
    if (!seen.has(label)) {
      seen.add(label);
      parts.push(label);
    }
  }

  return { date: day, clockIn, breakStart, breakEnd, clockOut, workedMinutes: clockOut - clockIn - breakTotal, note: parts.join(' / '), mergedBreaks };
}

/** One row per calendar day of the month that contains `month`. */
export function timesheetMonth(ledger: Ledger, sessions: Session[], month: ISODate, labels: TimesheetLabels, now: number): TimesheetRow[] {
  return eachDay(startOfMonth(month), endOfMonth(month)).map((day) => {
    const row: TimesheetRow = timesheetDay(day, sessions, ledger.profile, now);
    const x = ledger.day(day);
    const absences = [
      x.vacation > 0 ? labels.vacation : '',
      x.sick > 0 ? labels.sick : '',
      x.holiday > 0 ? `${labels.holiday}${ledger.holidays.get(day) ? ` (${ledger.holidays.get(day)})` : ''}` : '',
    ].filter(Boolean);
    if (absences.length) row.absence = absences.join(', ');
    return row;
  });
}

export interface TsvOptions {
  /** Append merged breaks to the note, e.g. "(Pausen: 12:30–13:00, 15:00–15:15)". */
  breakNote?: string;
}

/** "2026-11-01" → "01.11.2026" (understood as a date by German Excel). */
export function formatSheetDate(day: ISODate): string {
  const [y, m, d] = day.split('-');
  return `${d}.${m}.${y}`;
}

/**
 * Tab-separated block for columns C–F (clock-in, break start, break end,
 * clock-out), or B–F with the date in front when `withDate` is set.
 */
export function timesTsv(rows: TimesheetRow[], withDate = false): string {
  return rows
    .map((r) => {
      const times = [r.clockIn, r.breakStart, r.breakEnd, r.clockOut].map(formatClock);
      return (withDate ? [formatSheetDate(r.date), ...times] : times).join('\t');
    })
    .join('\n');
}

/** One note per line for column H. */
export function notesTsv(rows: TimesheetRow[], opts: TsvOptions = {}): string {
  return rows
    .map((r) => {
      const parts = [r.absence ?? '', r.note].filter(Boolean);
      let text = parts.join(' / ');
      if (r.mergedBreaks && opts.breakNote) text += ` (${opts.breakNote}: ${r.mergedBreaks})`;
      return text.replace(/[\t\n]/g, ' ');
    })
    .join('\n');
}
