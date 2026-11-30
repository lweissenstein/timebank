import { useMemo, useState } from 'react';
import { startOfMonth } from '../core/dates';
import { formatClock, notesTsv, timesheetMonth, timesTsv } from '../core/timesheet';
import { useI18n } from '../i18n';
import { useAppData } from './AppData';
import { Card } from './common';

const BREAK_NOTE_KEY = 'timebank.timesheetBreakNote';
const WITH_DATE_KEY = 'timebank.timesheetWithDate';

function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
}

/** Copies the month in the shape of the employer timesheet (columns C–F and H). */
export function TimesheetCard() {
  const { t, date, durShort, lang } = useI18n();
  const { ledger, sessions, today, now } = useAppData();
  const [month, setMonth] = useState(() => startOfMonth(today));
  const [breakNote, setBreakNoteState] = useState(() => {
    try {
      return localStorage.getItem(BREAK_NOTE_KEY) !== 'false';
    } catch {
      return true;
    }
  });
  const [withDate, setWithDateState] = useState(() => {
    try {
      return localStorage.getItem(WITH_DATE_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [copied, setCopied] = useState<string | null>(null);
  const [fallback, setFallback] = useState<string | null>(null);

  const rows = useMemo(
    () =>
      timesheetMonth(
        ledger,
        sessions,
        month,
        { vacation: t('stats.vacation'), sick: t('stats.sick'), holiday: t('stats.holiday') },
        now,
      ),
    [ledger, sessions, month, now, t],
  );
  const total = rows.reduce((sum, r) => sum + r.workedMinutes, 0);
  const label = new Intl.DateTimeFormat(lang === 'de' ? 'de-DE' : 'en-GB', {
    month: 'long',
    year: 'numeric',
  }).format(new Date(`${month}T00:00`));

  function setWithDate(v: boolean) {
    setWithDateState(v);
    try {
      localStorage.setItem(WITH_DATE_KEY, String(v));
    } catch {
      /* ignore */
    }
  }

  function setBreakNote(v: boolean) {
    setBreakNoteState(v);
    try {
      localStorage.setItem(BREAK_NOTE_KEY, String(v));
    } catch {
      /* ignore */
    }
  }

  async function copy(kind: 'times' | 'notes') {
    const text =
      kind === 'times'
        ? timesTsv(rows, withDate)
        : notesTsv(rows, breakNote ? { breakNote: t('timesheet.breaksWord') } : {});
    setFallback(null);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(kind);
      setTimeout(() => setCopied(null), 2500);
    } catch {
      setFallback(text);
    }
  }

  return (
    <Card title={t('timesheet.title')}>
      <div className="range-nav">
        <button
          className="btn icon"
          onClick={() => setMonth(shiftMonth(month, -1))}
          aria-label="previous"
        >
          ‹
        </button>
        <strong>{label}</strong>
        <button
          className="btn icon"
          onClick={() => setMonth(shiftMonth(month, 1))}
          aria-label="next"
        >
          ›
        </button>
      </div>
      <p className="hint">{withDate ? t('timesheet.hintWithDate') : t('timesheet.hint')}</p>
      <div className="toolbar wrap">
        <button className="btn primary" onClick={() => copy('times')}>
          {copied === 'times'
            ? t('timesheet.copied')
            : withDate
              ? t('timesheet.copyDateTimes')
              : t('timesheet.copyTimes')}
        </button>
        <button className="btn primary" onClick={() => copy('notes')}>
          {copied === 'notes' ? t('timesheet.copied') : t('timesheet.copyNotes')}
        </button>
      </div>
      <label className="check">
        <input type="checkbox" checked={withDate} onChange={(e) => setWithDate(e.target.checked)} />
        {t('timesheet.withDate')}
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={breakNote}
          onChange={(e) => setBreakNote(e.target.checked)}
        />
        {t('timesheet.breakNote')}
      </label>
      {fallback !== null && (
        <>
          <p className="hint">{t('timesheet.fallback')}</p>
          <textarea
            className="code"
            rows={6}
            readOnly
            value={fallback}
            onFocus={(e) => e.target.select()}
          />
        </>
      )}
      <div className="table-wrap">
        <table className="table compact timesheet">
          <thead>
            <tr>
              <th>{t('timesheet.date')}</th>
              <th>{t('timesheet.inOut')}</th>
              <th>{t('timesheet.break')}</th>
              <th>{t('timesheet.hours')}</th>
            </tr>
          </thead>
          <tbody>
            {rows
              .filter((r) => r.clockIn !== null || r.absence)
              .map((r) => (
                <tr key={r.date}>
                  <td className="nowrap">
                    {date(r.date, { weekday: 'short', day: '2-digit', month: '2-digit' })}
                    {r.absence && <div className="muted small">{r.absence}</div>}
                  </td>
                  <td className="nowrap">
                    {r.clockIn !== null
                      ? `${formatClock(r.clockIn)}–${formatClock(r.clockOut)}`
                      : ''}
                  </td>
                  <td className="nowrap">
                    {r.breakStart !== null
                      ? `${formatClock(r.breakStart)}–${formatClock(r.breakEnd)}`
                      : ''}
                    {r.mergedBreaks && <div className="muted small">{t('timesheet.merged')}</div>}
                  </td>
                  <td className="nowrap">
                    {r.workedMinutes ? durShort(r.workedMinutes / 60) : ''}
                  </td>
                </tr>
              ))}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={3}>
                <strong>{t('timesheet.total')}</strong>
              </td>
              <td className="nowrap">
                <strong>{durShort(total / 60)}</strong>
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </Card>
  );
}
