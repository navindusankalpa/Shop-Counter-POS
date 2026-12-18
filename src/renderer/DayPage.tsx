import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  countedCashCents,
  formatBusinessDate,
  LKR_DENOMINATIONS,
  type BusinessDayView,
  type ClosedDayResult,
  type ClosedDaySummary,
  type CloseCount,
  type DayState,
} from '../shared/day';
import { formatCents, parseRupeesToCents } from '../shared/money';
import { formatDateTime } from './format';

function DayError({ message }: { readonly message: string }): React.JSX.Element {
  return (
    <div className="alert alert-error" role="alert">
      <span className="material-symbols-outlined" aria-hidden="true">
        error
      </span>
      <span>{message}</span>
    </div>
  );
}

function DaySuccess({ message }: { readonly message: string }): React.JSX.Element {
  return (
    <div className="alert alert-success" role="status">
      <span className="material-symbols-outlined" aria-hidden="true">
        check_circle
      </span>
      <span>{message}</span>
    </div>
  );
}

function DayWarning({ message }: { readonly message: string }): React.JSX.Element {
  return (
    <div className="alert alert-warning" role="alert">
      <span className="material-symbols-outlined" aria-hidden="true">
        warning
      </span>
      <span>{message}</span>
    </div>
  );
}

function SummaryRow({
  label,
  value,
  strong = false,
}: {
  readonly label: string;
  readonly value: string;
  readonly strong?: boolean;
}): React.JSX.Element {
  return (
    <div className={strong ? 'summary-row summary-total' : 'summary-row'}>
      <span>{label}</span>
      <span>{value}</span>
    </div>
  );
}

type SummaryPrintState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'printing' }
  | { readonly kind: 'printed' }
  | { readonly kind: 'failed'; readonly message: string };

function ClosedSummaryCard({
  summary,
  backupPath,
  printState,
  onPrint,
}: {
  readonly summary: ClosedDaySummary;
  readonly backupPath?: string | null;
  readonly printState?: SummaryPrintState;
  readonly onPrint?: () => void;
}): React.JSX.Element {
  return (
    <section className="card" aria-labelledby="closed-day-heading">
      <h2 className="section-title" id="closed-day-heading">
        Last closed day · {summary.businessDate}
      </h2>
      <p className="card-lead">
        Opened by {summary.openedByName} at {formatDateTime(summary.openedAt)} · Closed by{' '}
        {summary.closedByName} at {formatDateTime(summary.closedAt)}
      </p>
      {backupPath !== undefined &&
        (backupPath === null ? (
          <DayWarning message="The day was closed, but the automatic backup could not be written. Ask the Owner to check the backup folder." />
        ) : (
          <DaySuccess message={`Verified backup saved to ${backupPath}`} />
        ))}
      <div className="summary-rows">
        <SummaryRow label="Opening cash" value={formatCents(summary.openingCashCents)} />
        <SummaryRow label="Bills" value={String(summary.salesCount)} />
        <SummaryRow label="Total sales" value={formatCents(summary.totalSalesCents)} />
        <SummaryRow label="Cash sales" value={formatCents(summary.cashSalesCents)} />
        <SummaryRow label="Card sales" value={formatCents(summary.cardSalesCents)} />
        <SummaryRow label="Paid in" value={formatCents(summary.paidInCents)} />
        <SummaryRow label="Paid out" value={formatCents(summary.paidOutCents)} />
        <SummaryRow label="Cash refunds" value={formatCents(summary.cashRefundsCents)} />
        <SummaryRow label="Expected cash" value={formatCents(summary.expectedCashCents)} />
        <SummaryRow label="Counted cash" value={formatCents(summary.countedCashCents)} />
        <SummaryRow
          label="Difference"
          value={formatCents(summary.differenceCents)}
          strong={summary.differenceCents !== 0}
        />
        {summary.closeNote.length > 0 && <SummaryRow label="Reason" value={summary.closeNote} />}
      </div>
      {printState?.kind === 'printed' && <DaySuccess message="Day summary printed." />}
      {printState?.kind === 'failed' && (
        <DayWarning message={`The day summary did not print. ${printState.message}`} />
      )}
      {onPrint !== undefined && (
        <div className="form-actions">
          <button
            type="button"
            className="btn btn-secondary"
            disabled={printState?.kind === 'printing'}
            onClick={onPrint}
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              print
            </span>
            {printState?.kind === 'printing' ? 'Printing…' : 'Print day summary'}
          </button>
        </div>
      )}
    </section>
  );
}

export function DayPage(): React.JSX.Element {
  const [state, setState] = useState<DayState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [openingCash, setOpeningCash] = useState('0.00');
  const [openingDay, setOpeningDay] = useState(false);
  const [movementDirection, setMovementDirection] = useState<'in' | 'out'>('in');
  const [movementAmount, setMovementAmount] = useState('');
  const [movementReason, setMovementReason] = useState('');
  const [recordingMovement, setRecordingMovement] = useState(false);
  const [showClose, setShowClose] = useState(false);
  const [closedResult, setClosedResult] = useState<ClosedDayResult | null>(null);
  const [summaryPrint, setSummaryPrint] = useState<SummaryPrintState>({ kind: 'idle' });

  async function printSummary(businessDayId: number): Promise<void> {
    setSummaryPrint({ kind: 'printing' });
    try {
      const result = await window.pos.printingPrintDaySummary({ businessDayId });
      setSummaryPrint(
        result.ok ? { kind: 'printed' } : { kind: 'failed', message: result.error.message },
      );
    } catch {
      setSummaryPrint({
        kind: 'failed',
        message: 'The secure connection to the app is unavailable. Please try again.',
      });
    }
  }

  const load = useCallback(async (): Promise<void> => {
    setLoadError(null);
    try {
      const result = await window.pos.dayGetState();
      if (result.ok) {
        setState(result.data);
      } else {
        setLoadError(result.error.message);
      }
    } catch {
      setLoadError('The secure connection to the app is unavailable. Please try again.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleOpenDay(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setActionError(null);
    setNotice(null);
    const cents = parseRupeesToCents(openingCash);
    if (cents === null) {
      setActionError('Enter the opening cash as a rupee amount, for example 5000.00.');
      return;
    }
    setOpeningDay(true);
    try {
      const result = await window.pos.dayOpen({ openingCashCents: cents });
      if (!result.ok) {
        setActionError(result.error.message);
        return;
      }
      setClosedResult(null);
      setNotice('Business day opened.');
      await load();
    } catch {
      setActionError('The secure connection to the app is unavailable. Please try again.');
    } finally {
      setOpeningDay(false);
    }
  }

  async function handleMovement(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setActionError(null);
    setNotice(null);
    const amountCents = parseRupeesToCents(movementAmount);
    if (amountCents === null || amountCents <= 0) {
      setActionError('Enter an amount more than Rs. 0.00.');
      return;
    }
    if (movementReason.trim().length === 0) {
      setActionError('A reason is required for cash paid in or out.');
      return;
    }
    setRecordingMovement(true);
    try {
      const result = await window.pos.dayAddCashMovement({
        direction: movementDirection,
        amountCents,
        reason: movementReason,
      });
      if (!result.ok) {
        setActionError(result.error.message);
        return;
      }
      setState((current) => (current ? { ...current, current: result.data } : current));
      setMovementAmount('');
      setMovementReason('');
      setNotice(movementDirection === 'in' ? 'Cash paid in recorded.' : 'Cash paid out recorded.');
    } catch {
      setActionError('The secure connection to the app is unavailable. Please try again.');
    } finally {
      setRecordingMovement(false);
    }
  }

  async function handleClosed(result: ClosedDayResult): Promise<void> {
    setClosedResult(result);
    setShowClose(false);
    void printSummary(result.id);
    setNotice(
      result.backupPath !== null
        ? 'Business day closed and a verified backup was saved.'
        : 'Business day closed.',
    );
    await load();
  }

  const current = state?.current ?? null;
  const lastClosed = state?.lastClosed ?? null;
  const today = formatBusinessDate(new Date());

  if (loadError !== null) {
    return (
      <div className="page">
        <div className="page-header">
          <div>
            <h1>Day</h1>
            <p>Open the business day, record cash movements and close with a note-by-note count.</p>
          </div>
        </div>
        <div className="card">
          <DayError message={loadError} />
          <div className="form-actions">
            <button type="button" className="btn btn-secondary" onClick={() => void load()}>
              Try again
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Day</h1>
          <p>
            Open the business day with opening cash, record cash paid in or out with a reason, and
            close with a note-by-note count. Closing saves a verified backup.
          </p>
        </div>
        <div className="billing-header-actions">
          <span
            className={
              current !== null ? 'status-badge status-badge-active' : 'status-badge status-badge-disabled'
            }
          >
            {current !== null ? `Day open · ${current.businessDate}` : 'Day closed'}
          </span>
        </div>
      </div>

      {actionError !== null && <DayError message={actionError} />}
      {notice !== null && <DaySuccess message={notice} />}

      {state === null ? (
        <div className="card">
          <p className="card-lead">Loading the business day…</p>
        </div>
      ) : current === null ? (
        <>
          <section className="card" aria-labelledby="open-day-heading">
            <h2 className="section-title" id="open-day-heading">
              Open business day · {today}
            </h2>
            <p className="card-lead">
              Count the cash in the drawer before the first sale and enter it as opening cash.
            </p>
            <form className="form-stack" onSubmit={(event) => void handleOpenDay(event)} noValidate>
              <div className="field field-narrow">
                <label htmlFor="day-opening-cash">Opening cash (Rs.)</label>
                <input
                  id="day-opening-cash"
                  className="input"
                  inputMode="decimal"
                  value={openingCash}
                  onChange={(event) => setOpeningCash(event.target.value)}
                />
                <span className="hint">For example 5000.00. Enter 0.00 if the drawer is empty.</span>
              </div>
              <div className="form-actions">
                <button type="submit" className="btn btn-primary" disabled={openingDay}>
                  <span className="material-symbols-outlined" aria-hidden="true">
                    today
                  </span>
                  {openingDay ? 'Opening…' : 'Open day'}
                </button>
              </div>
            </form>
          </section>

          {lastClosed !== null && (
            <ClosedSummaryCard
              summary={lastClosed}
              {...(closedResult !== null && closedResult.id === lastClosed.id
                ? { backupPath: closedResult.backupPath }
                : {})}
              printState={summaryPrint}
              onPrint={() => void printSummary(lastClosed.id)}
            />
          )}
        </>
      ) : (
        <>
          <section className="card day-summary-card" aria-labelledby="day-totals-heading">
            <div className="day-summary-header">
              <div>
                <h2 className="section-title" id="day-totals-heading">
                  Business day · {current.businessDate}
                </h2>
                <p className="card-lead">
                  Opened by {current.openedByName} at {formatDateTime(current.openedAt)}
                </p>
              </div>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  setActionError(null);
                  setNotice(null);
                  setShowClose(true);
                }}
              >
                <span className="material-symbols-outlined" aria-hidden="true">
                  lock_clock
                </span>
                Close day
              </button>
            </div>
            <div className="stat-grid">
              <div className="stat-card">
                <span className="stat-label">Opening cash</span>
                <strong>{formatCents(current.openingCashCents)}</strong>
              </div>
              <div className="stat-card">
                <span className="stat-label">Bills</span>
                <strong>{current.salesCount}</strong>
              </div>
              <div className="stat-card">
                <span className="stat-label">Total sales</span>
                <strong>{formatCents(current.totalSalesCents)}</strong>
              </div>
              <div className="stat-card">
                <span className="stat-label">Cash sales</span>
                <strong>{formatCents(current.cashSalesCents)}</strong>
              </div>
              <div className="stat-card">
                <span className="stat-label">Card sales</span>
                <strong>{formatCents(current.cardSalesCents)}</strong>
              </div>
              <div className="stat-card">
                <span className="stat-label">Paid in</span>
                <strong>{formatCents(current.paidInCents)}</strong>
              </div>
              <div className="stat-card">
                <span className="stat-label">Paid out</span>
                <strong>{formatCents(current.paidOutCents)}</strong>
              </div>
              <div className="stat-card">
                <span className="stat-label">Cash refunds</span>
                <strong>{formatCents(current.cashRefundsCents)}</strong>
              </div>
              <div className="stat-card stat-card-highlight">
                <span className="stat-label">Expected cash in drawer</span>
                <strong>{formatCents(current.expectedCashCents)}</strong>
              </div>
            </div>
            <p className="hint">
              Expected cash = opening cash + cash sales + paid in − paid out. Cash refunds arrive in a
              later phase.
            </p>
          </section>

          <div className="day-columns">
            <section className="card" aria-labelledby="cash-movement-heading">
              <h2 className="section-title" id="cash-movement-heading">
                Cash paid in or out
              </h2>
              <form className="form-stack" onSubmit={(event) => void handleMovement(event)} noValidate>
                <div className="form-grid-two">
                  <div className="field">
                    <label htmlFor="day-movement-direction">Type</label>
                    <select
                      id="day-movement-direction"
                      className="input"
                      value={movementDirection}
                      onChange={(event) =>
                        setMovementDirection(event.target.value === 'out' ? 'out' : 'in')
                      }
                    >
                      <option value="in">Paid in</option>
                      <option value="out">Paid out</option>
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="day-movement-amount">Amount (Rs.)</label>
                    <input
                      id="day-movement-amount"
                      className="input"
                      inputMode="decimal"
                      value={movementAmount}
                      onChange={(event) => setMovementAmount(event.target.value)}
                    />
                  </div>
                  <div className="field field-span">
                    <label htmlFor="day-movement-reason">Reason</label>
                    <input
                      id="day-movement-reason"
                      className="input"
                      maxLength={200}
                      placeholder="For example: Float top-up or courier payment"
                      value={movementReason}
                      onChange={(event) => setMovementReason(event.target.value)}
                    />
                  </div>
                </div>
                <div className="form-actions">
                  <button type="submit" className="btn btn-primary" disabled={recordingMovement}>
                    {recordingMovement ? 'Recording…' : 'Record cash movement'}
                  </button>
                </div>
              </form>
            </section>

            <section className="card" aria-labelledby="movement-list-heading">
              <h2 className="section-title" id="movement-list-heading">
                Cash movements today
              </h2>
              {current.cashMovements.length === 0 ? (
                <p className="card-lead">No cash paid in or out yet today.</p>
              ) : (
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th scope="col">Time</th>
                        <th scope="col">Type</th>
                        <th scope="col">Reason</th>
                        <th scope="col">By</th>
                        <th scope="col">Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {current.cashMovements.map((movement) => (
                        <tr key={movement.id}>
                          <td>{formatDateTime(movement.at)}</td>
                          <td>{movement.direction === 'in' ? 'Paid in' : 'Paid out'}</td>
                          <td>{movement.reason}</td>
                          <td>{movement.userName}</td>
                          <td>
                            {movement.direction === 'in' ? '+' : '−'}
                            {formatCents(movement.amountCents)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>

          {lastClosed !== null && (
            <ClosedSummaryCard
              summary={lastClosed}
              printState={summaryPrint}
              onPrint={() => void printSummary(lastClosed.id)}
            />
          )}
        </>
      )}

      {showClose && current !== null && (
        <CloseDayDialog
          current={current}
          onClose={() => setShowClose(false)}
          onClosed={handleClosed}
        />
      )}
    </div>
  );
}

interface CloseDayDialogProps {
  readonly current: BusinessDayView;
  readonly onClose: () => void;
  readonly onClosed: (result: ClosedDayResult) => Promise<void>;
}

function CloseDayDialog({ current, onClose, onClosed }: CloseDayDialogProps): React.JSX.Element {
  const [countsText, setCountsText] = useState<Record<number, string>>({});
  const [closeNote, setCloseNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const parsedCounts = LKR_DENOMINATIONS.map((denomination) => {
    const raw = (countsText[denomination.cents] ?? '').trim();
    if (raw.length === 0) {
      return { denomination, count: 0, valid: true };
    }
    if (!/^\d+$/.test(raw)) {
      return { denomination, count: 0, valid: false };
    }
    const count = Number.parseInt(raw, 10);
    return { denomination, count, valid: Number.isSafeInteger(count) && count <= 1_000_000 };
  });
  const allValid = parsedCounts.every((entry) => entry.valid);
  const validCounts: CloseCount[] = parsedCounts
    .filter((entry) => entry.valid && entry.count > 0)
    .map((entry) => ({ denominationCents: entry.denomination.cents, count: entry.count }));
  let countedCash: number;
  try {
    countedCash = countedCashCents(validCounts);
  } catch {
    countedCash = 0;
  }
  const difference = countedCash - current.expectedCashCents;

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (submitting) {
      return;
    }
    setError(null);
    if (!allValid) {
      setError('Enter whole note and coin counts from 0 upwards.');
      return;
    }
    if (difference !== 0 && closeNote.trim().length === 0) {
      setError('The counted cash differs from the expected cash. Enter a reason for the difference.');
      return;
    }
    setSubmitting(true);
    try {
      const result = await window.pos.dayClose({ counts: validCounts, closeNote });
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      await onClosed(result.data);
    } catch {
      setError('The secure connection to the app is unavailable. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="modal-backdrop">
      <div className="modal modal-wide" role="dialog" aria-modal="true" aria-labelledby="close-day-title">
        <div className="modal-header">
          <h2 className="section-title" id="close-day-title">
            Close business day · {current.businessDate}
          </h2>
          <button
            type="button"
            className="btn-icon"
            aria-label="Close"
            onClick={onClose}
            disabled={submitting}
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              close
            </span>
          </button>
        </div>
        {error !== null && <DayError message={error} />}
        <form className="form-stack" onSubmit={(event) => void submit(event)} noValidate>
          <p className="card-lead">
            Count every note and coin in the drawer. Expected cash is{' '}
            <strong>{formatCents(current.expectedCashCents)}</strong>.
          </p>
          <div className="table-wrap">
            <table className="line-table count-table">
              <thead>
                <tr>
                  <th scope="col">Note / coin</th>
                  <th scope="col">Count</th>
                  <th scope="col">Amount</th>
                </tr>
              </thead>
              <tbody>
                {LKR_DENOMINATIONS.map((denomination) => {
                  const state = parsedCounts.find(
                    (entry) => entry.denomination.cents === denomination.cents,
                  );
                  const count = state?.valid === true ? (state?.count ?? 0) : 0;
                  return (
                    <tr key={denomination.cents}>
                      <td>{denomination.label}</td>
                      <td>
                        <input
                          className="input count-input"
                          aria-label={`Count of ${denomination.label}`}
                          inputMode="numeric"
                          value={countsText[denomination.cents] ?? ''}
                          disabled={submitting}
                          onChange={(event) =>
                            setCountsText((currentText) => ({
                              ...currentText,
                              [denomination.cents]: event.target.value,
                            }))
                          }
                        />
                      </td>
                      <td>{formatCents(denomination.cents * count)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="summary-rows">
            <SummaryRow label="Counted cash" value={formatCents(countedCash)} />
            <SummaryRow label="Expected cash" value={formatCents(current.expectedCashCents)} />
            <SummaryRow
              label="Difference"
              value={formatCents(difference)}
              strong={difference !== 0}
            />
          </div>
          {difference !== 0 && (
            <div className="field">
              <label htmlFor="close-day-note">Reason for the difference</label>
              <input
                id="close-day-note"
                className="input"
                maxLength={300}
                value={closeNote}
                disabled={submitting}
                onChange={(event) => setCloseNote(event.target.value)}
              />
              <span className="hint">Required because the counted cash differs from expected.</span>
            </div>
          )}
          <p className="hint">
            Closing freezes today&apos;s totals and saves a verified backup of the database. Daily
            summary printing comes in the printing phase.
          </p>
          <div className="form-actions">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={onClose}
              disabled={submitting}
            >
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={submitting}>
              {submitting ? 'Closing day…' : 'Close day'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
