import { eachDay, endOfMonth, MS_PER_MINUTE, startOfMonth, toISODate, type ISODate } from './dates';
import type { Ledger } from './ledger';
import type { Profile, Session } from './types';
import { CONTINUITY_MS } from './worktime';

const CONTINUITY_MINUTES = CONTINUITY_MS / MS_PER_MINUTE;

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
): Omit<TimesheetRow, 'absence'> {
  const counting = new Set(profile.areas.filter((a) => a.countsAsWork).map((a) => a.id));
  const list = sessions
    .filter((s) => !s.deleted && s.end !== null && counting.has(s.areaId) && toISODate(new Date(s.start)) === day)
    .sort((a, b) => a.start - b.start);
  const empty = { date: day, clockIn: null, breakStart: null, breakEnd: null, clockOut: null, workedMinutes: 0, note: '' };
  if (list.length === 0) return empty;

  // Work on whole minutes: round every start/end first, so that clock times,
  // breaks and worked time are consistent with each other.
  const blocks = list.map((x) => ({ start: minutesOfDay(x.start, day), end: minutesOfDay(x.end!, day), inner: Math.round(x.breakMinutes) }));
  const clockIn = blocks[0].start;
  const clockOut = Math.max(...blocks.map((x) => x.end));

  // Gaps between blocks (overlaps merged). Gaps under 2 minutes are switching
  // slips, not breaks (same rule as continuous tracking).
  const gaps: { start: number; end: number }[] = [];
  let lastEnd = blocks[0].end;
  for (const x of blocks.slice(1)) {
    if (x.start - lastEnd >= CONTINUITY_MINUTES) gaps.push({ start: lastEnd, end: x.start });
    lastEnd = Math.max(lastEnd, x.end);
  }
  const inner = blocks.reduce((sum, x) => sum + x.inner, 0); // breaks without times
  const gapSum = gaps.reduce((sum, g) => sum + g.end - g.start, 0);
  const breakTotal = gapSum + inner;

  let breakStart: number | null = null;
  let breakEnd: number | null = null;
  let mergedBreaks: string | undefined;
  if (breakTotal > 0) {
    const longest = gaps.reduce<{ start: number; end: number } | null>((best, g) => (!best || g.end - g.start > best.end - best.start ? g : best), null);
    // Place the (merged) break at the longest gap, otherwise in the middle of the day.
    breakStart = longest ? longest.start : clockIn + Math.round((clockOut - clockIn - breakTotal) / 2);
    breakStart = Math.min(Math.max(breakStart, clockIn), clockOut - breakTotal);
    breakEnd = breakStart + breakTotal;
    // Note the real breaks only if there was more than one, or one without times.
    const pieces = gaps.length + (inner > 0 ? 1 : 0);
    if (pieces > 1 || gaps.length === 0) {
      const listed = gaps.map((g) => `${formatClock(g.start)}–${formatClock(g.end)}`);
      if (inner > 0) listed.push(`${inner} min`);
      mergedBreaks = listed.join(', ');
    }
  }
  const workedMinutes = clockOut - clockIn - breakTotal;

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

  return { date: day, clockIn, breakStart, breakEnd, clockOut, workedMinutes, note: parts.join(' / '), mergedBreaks };
}

/** One row per calendar day of the month that contains `month` (running sessions are not exported). */
export function timesheetMonth(ledger: Ledger, sessions: Session[], month: ISODate, labels: TimesheetLabels): TimesheetRow[] {
  return eachDay(startOfMonth(month), endOfMonth(month)).map((day) => {
    const row: TimesheetRow = timesheetDay(day, sessions, ledger.profile);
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
