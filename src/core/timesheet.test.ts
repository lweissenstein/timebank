import { describe, expect, it } from 'vitest';
import { dayStartMs, MS_PER_HOUR, MS_PER_MINUTE } from './dates';
import { Ledger } from './ledger';
import { absence, testProfile } from './testUtils';
import type { Session } from './types';
import { notesTsv, timesheetDay, timesheetMonth, timesTsv } from './timesheet';

const DAY = '2026-11-17';
const at = (h: number, m = 0) => dayStartMs(DAY) + h * MS_PER_HOUR + m * MS_PER_MINUTE;
let n = 0;
function s(areaId: string, categoryId: string, from: number, to: number, breakMinutes = 0): Session {
  return { id: `t${++n}`, areaId, categoryId, start: from, end: to, breakMinutes, pausedAt: null, note: '', thesisRelevant: false, updatedAt: 0 };
}
const profile = testProfile({
  areas: [
    { id: 'bob', name: 'Project Bob', color: '#000', countsAsWork: true, hidden: false, categories: [{ id: 'dev', name: 'Development', hidden: false }] },
    { id: 'app', name: 'xr.codes', color: '#000', countsAsWork: true, hidden: false, categories: [{ id: 'doc', name: 'Dokumentation', hidden: false }] },
    { id: 'thesis', name: 'Thesis', color: '#000', countsAsWork: false, hidden: false, categories: [{ id: 'w', name: 'Write', hidden: false }] },
  ],
});

describe('timesheet day', () => {
  it('one lunch break between two blocks', () => {
    const r = timesheetDay(DAY, [s('bob', 'dev', at(9), at(12, 30)), s('app', 'doc', at(13, 15), at(17, 45))], profile, 0);
    expect([r.clockIn, r.breakStart, r.breakEnd, r.clockOut]).toEqual([540, 750, 795, 1065]);
    expect(r.workedMinutes).toBe(480);
    expect(r.note).toBe('Project Bob - Development / xr.codes - Dokumentation');
    expect(r.mergedBreaks).toBeUndefined();
  });

  it('merges several breaks into one of the same total length and notes them', () => {
    const r = timesheetDay(
      DAY,
      [s('bob', 'dev', at(9), at(12)), s('bob', 'dev', at(12, 45), at(15)), s('app', 'doc', at(15, 15), at(18))],
      profile,
      0,
    );
    expect([r.breakStart, r.breakEnd]).toEqual([720, 780]); // 60 min placed at the longest break (12:00)
    expect(r.workedMinutes).toBe(18 * 60 - 9 * 60 - 60);
    expect(r.mergedBreaks).toBe('12:00–12:45, 15:00–15:15');
    expect(r.note).toBe('Project Bob - Development / xr.codes - Dokumentation');
  });

  it('places a break without times in the middle and excludes non-work areas', () => {
    const r = timesheetDay(DAY, [s('bob', 'dev', at(9), at(17), 30), s('thesis', 'w', at(19), at(20))], profile, 0);
    expect([r.clockIn, r.clockOut, r.breakEnd! - r.breakStart!]).toEqual([540, 1020, 30]);
    expect(r.workedMinutes).toBe(450);
    expect(r.mergedBreaks).toBe('30 min');
    expect(r.note).toBe('Project Bob - Development');
  });

  it('empty day', () => {
    expect(timesheetDay(DAY, [], profile, 0)).toMatchObject({ clockIn: null, note: '' });
  });
});

describe('timesheet month and copy blocks', () => {
  it('one row per calendar day, absences in the note', () => {
    const sessions = [s('bob', 'dev', at(9), at(12, 30)), s('bob', 'dev', at(13), at(17))];
    const ledger = new Ledger({ profile, holidays: new Map(), sessions, absences: [absence('2026-11-18', 'sick')], now: 0 });
    const rows = timesheetMonth(ledger, sessions, '2026-11-01', { vacation: 'Urlaub', sick: 'Krank', holiday: 'Feiertag' }, 0);
    expect(rows).toHaveLength(30);
    const times = timesTsv(rows).split('\n');
    expect(times).toHaveLength(30);
    expect(times[16]).toBe('09:00\t12:30\t13:00\t17:00');
    expect(times[0]).toBe('\t\t\t');
    const notes = notesTsv(rows).split('\n');
    expect(notes[16]).toBe('Project Bob - Development');
    expect(notes[17]).toBe('Krank');
  });

  it('adds merged breaks to the note when asked', () => {
    const sessions = [s('bob', 'dev', at(9), at(12)), s('bob', 'dev', at(12, 30), at(15)), s('bob', 'dev', at(15, 10), at(17))];
    const ledger = new Ledger({ profile, holidays: new Map(), sessions, absences: [], now: 0 });
    const rows = timesheetMonth(ledger, sessions, '2026-11-01', { vacation: 'U', sick: 'K', holiday: 'F' }, 0);
    expect(notesTsv(rows, { breakNote: 'Pausen' }).split('\n')[16]).toBe('Project Bob - Development (Pausen: 12:00–12:30, 15:00–15:10)');
  });

  it('can put the date in front (paste at B9)', () => {
    const sessions = [s('bob', 'dev', at(9), at(17))];
    const ledger = new Ledger({ profile, holidays: new Map(), sessions, absences: [], now: 0 });
    const rows = timesheetMonth(ledger, sessions, '2026-11-01', { vacation: 'U', sick: 'K', holiday: 'F' }, 0);
    const lines = timesTsv(rows, true).split('\n');
    expect(lines[0]).toBe('01.11.2026\t\t\t\t');
    expect(lines[16]).toBe('17.11.2026\t09:00\t\t\t17:00');
  });
});
