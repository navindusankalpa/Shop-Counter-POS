import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { AuthUser } from '../shared/auth';
import { formatCents, formatQuantity, parseQuantity } from '../shared/money';
import { bpsToPercent } from '../shared/shop';
import {
  cumulativeRefund,
  type ReturnResult,
  type SaleForReturn,
  type SaleForReturnLine,
} from '../shared/returns';
import type { TaxInvoiceView } from '../shared/taxInvoice';

interface LineEntry {
  readonly quantity: string;
  readonly restock: boolean;
}

function Alert({
  kind,
  message,
}: {
  readonly kind: 'error' | 'success' | 'warning';
  readonly message: string;
}): React.JSX.Element {
  const icon = kind === 'error' ? 'error' : kind === 'warning' ? 'warning' : 'check_circle';
  return (
    <div
      className={`alert alert-${kind}`}
      role={kind === 'success' ? 'status' : 'alert'}
    >
      <span className="material-symbols-outlined" aria-hidden="true">
        {icon}
      </span>
      <span>{message}</span>
    </div>
  );
}

function plannedQuantity(line: SaleForReturnLine, entry: LineEntry | undefined): number | null {
  if (entry === undefined || entry.quantity.trim() === '' || entry.quantity.trim() === '0') {
    return 0;
  }
  return parseQuantity(entry.quantity, line.weighed);
}

export function ReturnsPage({ actor }: { readonly actor: AuthUser }): React.JSX.Element {
  const isOwner = actor.role === 'owner';
  const canReturn = isOwner || actor.permissions.includes('returns.accept');
  const searchRef = useRef<HTMLInputElement | null>(null);

  const [query, setQuery] = useState('');
  const [manual, setManual] = useState(false);
  const [searching, setSearching] = useState(false);
  const [findError, setFindError] = useState<string | null>(null);
  const [sale, setSale] = useState<SaleForReturn | null>(null);
  const [entries, setEntries] = useState<Record<number, LineEntry>>({});
  const [reason, setReason] = useState('');
  const [recording, setRecording] = useState(false);
  const [recordError, setRecordError] = useState<string | null>(null);
  const [result, setResult] = useState<ReturnResult | null>(null);
  const [slipNotice, setSlipNotice] = useState<string | null>(null);
  const [invoice, setInvoice] = useState<TaxInvoiceView | null>(null);
  const [invoiceBusy, setInvoiceBusy] = useState(false);
  const [invoiceError, setInvoiceError] = useState<string | null>(null);
  const [invoiceNotice, setInvoiceNotice] = useState<string | null>(null);
  const [buyer, setBuyer] = useState({ tin: '', name: '', address: '', phone: '' });

  useEffect(() => {
    searchRef.current?.focus();
  }, []);

  async function loadSale(saleId: number): Promise<void> {
    const response = await window.pos.returnsGetSale({ saleId });
    if (response.ok) {
      setSale(response.data);
      setEntries({});
      const invoiceResponse = await window.pos.taxInvoiceGetForSale({ saleId });
      setInvoice(invoiceResponse.ok ? invoiceResponse.data : null);
    }
  }

  async function find(useManual: boolean): Promise<void> {
    setFindError(null);
    setRecordError(null);
    setResult(null);
    setSlipNotice(null);
    setInvoiceError(null);
    setInvoiceNotice(null);
    setSearching(true);
    try {
      const response = await window.pos.returnsFindSale({ query, manual: useManual });
      if (response.ok) {
        setManual(useManual);
        setSale(response.data);
        setEntries({});
        setReason('');
        const invoiceResponse = await window.pos.taxInvoiceGetForSale({ saleId: response.data.saleId });
        setInvoice(invoiceResponse.ok ? invoiceResponse.data : null);
      } else {
        setSale(null);
        setFindError(response.error.message);
      }
    } catch {
      setFindError('The secure connection to the app is unavailable. Please try again.');
    } finally {
      setSearching(false);
    }
  }

  function setEntry(lineId: number, patch: Partial<LineEntry>): void {
    setEntries((current) => {
      const existing = current[lineId] ?? { quantity: '', restock: true };
      return { ...current, [lineId]: { ...existing, ...patch } };
    });
  }

  const previews = sale?.lines.map((line) => {
    const entry = entries[line.saleLineId];
    const quantity = plannedQuantity(line, entry);
    if (quantity === null || quantity <= 0) {
      return { line, quantity: 0, refundCents: 0, invalid: quantity === null, tooMany: false };
    }
    const tooMany = quantity > line.remainingQuantityThousandths;
    const refundCents = tooMany
      ? 0
      : cumulativeRefund({
          lineTotalCents: line.lineTotalCents,
          soldQuantityThousandths: line.soldQuantityThousandths,
          returnedAfterThousandths: line.returnedQuantityThousandths + quantity,
          refundedSoFarCents: line.refundedCents,
        });
    return { line, quantity, refundCents, invalid: false, tooMany };
  });
  const selected = (previews ?? []).filter((item) => item.quantity > 0);
  const refundTotal = selected.reduce((sum, item) => sum + item.refundCents, 0);
  const invalidLine = (previews ?? []).find((item) => item.invalid || item.tooMany);
  const cancelsBill =
    selected.length > 0 &&
    sale !== null &&
    sale.lines.every((line) => {
      const item = (previews ?? []).find((candidate) => candidate.line.saleLineId === line.saleLineId);
      return line.remainingQuantityThousandths - (item?.quantity ?? 0) <= 0;
    });

  async function recordReturn(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (sale === null) {
      return;
    }
    setRecordError(null);
    setResult(null);
    if (invalidLine !== undefined) {
      setRecordError(
        invalidLine.tooMany
          ? `Only ${formatQuantity(invalidLine.line.remainingQuantityThousandths)} of ${invalidLine.line.productName} can be returned.`
          : `Enter a valid quantity for ${invalidLine.line.productName}.`,
      );
      return;
    }
    if (selected.length === 0) {
      setRecordError('Enter a quantity for at least one item to return.');
      return;
    }
    if (reason.trim().length === 0) {
      setRecordError('Enter the reason for the return.');
      return;
    }
    setRecording(true);
    try {
      const response = await window.pos.returnsCreate({
        saleId: sale.saleId,
        clientRequestId: crypto.randomUUID(),
        reason,
        lines: selected.map((item) => ({
          saleLineId: item.line.saleLineId,
          quantityThousandths: item.quantity,
          restock: entries[item.line.saleLineId]?.restock ?? true,
        })),
      });
      if (!response.ok) {
        setRecordError(response.error.message);
        return;
      }
      setResult(response.data);
      setReason('');
      await loadSale(sale.saleId);
    } catch {
      setRecordError('The secure connection to the app is unavailable. Please try again.');
    } finally {
      setRecording(false);
    }
  }

  async function printSlip(): Promise<void> {
    if (result === null) {
      return;
    }
    setSlipNotice(null);
    try {
      const response = await window.pos.returnsPrintSlip({ returnId: result.returnId });
      setSlipNotice(response.ok ? 'Return slip sent to the printer.' : response.error.message);
    } catch {
      setSlipNotice('The secure connection to the app is unavailable. Please try again.');
    }
  }

  async function issueInvoice(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (sale === null) {
      return;
    }
    setInvoiceError(null);
    setInvoiceNotice(null);
    setInvoiceBusy(true);
    try {
      const response = await window.pos.taxInvoiceIssue({
        saleId: sale.saleId,
        purchaser: buyer,
      });
      if (response.ok) {
        setInvoice(response.data);
        setInvoiceNotice(`Tax invoice ${response.data.serial} issued.`);
        setSale({ ...sale, taxInvoiceSerial: response.data.serial });
      } else {
        setInvoiceError(response.error.message);
      }
    } catch {
      setInvoiceError('The secure connection to the app is unavailable. Please try again.');
    } finally {
      setInvoiceBusy(false);
    }
  }

  async function printInvoice(): Promise<void> {
    if (invoice === null) {
      return;
    }
    setInvoiceError(null);
    setInvoiceNotice(null);
    setInvoiceBusy(true);
    try {
      const response = await window.pos.taxInvoicePrint({ invoiceId: invoice.invoiceId });
      if (response.ok) {
        setInvoiceNotice('Tax invoice sent to the printer.');
      } else {
        setInvoiceError(response.error.message);
      }
    } catch {
      setInvoiceError('The secure connection to the app is unavailable. Please try again.');
    } finally {
      setInvoiceBusy(false);
    }
  }

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Returns</h1>
          <p>
            Scan the receipt barcode, or type the bill number, to find a sale. Returned items are
            refunded in cash. Goods that go back into stock are added to inventory.
          </p>
        </div>
      </div>

      <form
        className="card returns-search"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          void find(manual);
        }}
      >
        <div className="field scan-field">
          <label htmlFor="returns-query">Receipt barcode or bill number</label>
          <input
            id="returns-query"
            ref={searchRef}
            className="input"
            autoComplete="off"
            spellCheck={false}
            placeholder="000482-7Q4K or B-000482"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <label className="checkbox-row" htmlFor="returns-manual">
          <input
            id="returns-manual"
            type="checkbox"
            checked={manual}
            onChange={(event) => setManual(event.target.checked)}
          />
          <span>Search by bill number without the barcode check (logged)</span>
        </label>
        <button type="submit" className="btn btn-primary" disabled={searching || query.trim() === ''}>
          <span className="material-symbols-outlined" aria-hidden="true">
            search
          </span>
          {searching ? 'Searching…' : 'Find sale'}
        </button>
      </form>

      {findError !== null && (
        <div className="card">
          <Alert kind="error" message={findError} />
          {!manual && (
            <div className="form-actions">
              <button type="button" className="btn btn-secondary" onClick={() => void find(true)}>
                Search by bill number instead
              </button>
            </div>
          )}
        </div>
      )}

      {sale !== null && (
        <>
          <section className="card" aria-labelledby="sale-summary-heading">
            <h2 className="section-title" id="sale-summary-heading">
              Sale {sale.billNumber}
            </h2>
            <p className="card-lead">
              {new Date(sale.soldAt).toLocaleString('en-GB', { timeZone: 'Asia/Colombo' })} · Cashier{' '}
              {sale.cashierName} · Total {formatCents(sale.totalCents)} · Refunded{' '}
              {formatCents(sale.refundedCents)}
            </p>
            {!sale.codeChecked && (
              <Alert
                kind="warning"
                message="Found without the barcode check. This search is recorded in the activity log."
              />
            )}
            {sale.fullyReturned && <Alert kind="warning" message="Every item on this bill has been returned." />}

            <div className="table-wrap">
              <table className="line-table">
                <thead>
                  <tr>
                    <th scope="col">Item</th>
                    <th scope="col">Sold</th>
                    <th scope="col">Returned</th>
                    <th scope="col">Left</th>
                    <th scope="col">Paid</th>
                    {canReturn && <th scope="col">Return qty</th>}
                    {canReturn && <th scope="col">Back to stock</th>}
                    {canReturn && <th scope="col">Refund</th>}
                  </tr>
                </thead>
                <tbody>
                  {sale.lines.map((line) => {
                    const entry = entries[line.saleLineId];
                    const preview = previews?.find((item) => item.line.saleLineId === line.saleLineId);
                    return (
                      <tr key={line.saleLineId}>
                        <td>{line.productName}</td>
                        <td>{formatQuantity(line.soldQuantityThousandths)} {line.unit}</td>
                        <td>{formatQuantity(line.returnedQuantityThousandths)}</td>
                        <td>{formatQuantity(line.remainingQuantityThousandths)}</td>
                        <td>{formatCents(line.lineTotalCents)}</td>
                        {canReturn && (
                          <td>
                            <input
                              className="input qty-input"
                              aria-label={`Return quantity for ${line.productName}`}
                              inputMode={line.weighed ? 'decimal' : 'numeric'}
                              disabled={line.remainingQuantityThousandths <= 0 || recording}
                              value={entry?.quantity ?? ''}
                              placeholder="0"
                              onChange={(event) => setEntry(line.saleLineId, { quantity: event.target.value })}
                            />
                          </td>
                        )}
                        {canReturn && (
                          <td>
                            <label className="checkbox-row" htmlFor={`restock-${line.saleLineId}`}>
                              <input
                                id={`restock-${line.saleLineId}`}
                                type="checkbox"
                                checked={entry?.restock ?? true}
                                disabled={recording}
                                onChange={(event) =>
                                  setEntry(line.saleLineId, { restock: event.target.checked })
                                }
                              />
                              <span>Yes</span>
                            </label>
                          </td>
                        )}
                        {canReturn && (
                          <td>{preview && preview.refundCents > 0 ? formatCents(preview.refundCents) : '—'}</td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {canReturn && sale.lines.some((line) => line.remainingQuantityThousandths > 0) && (
              <form className="form-stack" onSubmit={(event) => void recordReturn(event)} noValidate>
                <div className="field">
                  <label htmlFor="return-reason">Reason for the return</label>
                  <input
                    id="return-reason"
                    className="input"
                    maxLength={200}
                    value={reason}
                    disabled={recording}
                    onChange={(event) => setReason(event.target.value)}
                  />
                </div>
                {cancelsBill && (
                  <Alert kind="warning" message="Returning every item cancels this bill." />
                )}
                {recordError !== null && <Alert kind="error" message={recordError} />}
                <div className="summary-rows">
                  <div className="summary-row summary-total">
                    <span>Cash refund</span>
                    <span>{formatCents(refundTotal)}</span>
                  </div>
                </div>
                <div className="form-actions">
                  <button type="submit" className="btn btn-primary" disabled={recording || selected.length === 0}>
                    <span className="material-symbols-outlined" aria-hidden="true">
                      assignment_return
                    </span>
                    {recording ? 'Recording…' : `Record return and refund ${formatCents(refundTotal)}`}
                  </button>
                </div>
              </form>
            )}

            {result !== null && (
              <div className="form-stack">
                <Alert
                  kind="success"
                  message={`Return ${result.returnNumber} recorded. Cash refund ${formatCents(result.refundCents)}.${
                    result.cancelsSale ? ' The bill is now cancelled.' : ''
                  }`}
                />
                {result.lines.some((line) => line.restock) && (
                  <p className="hint">
                    Back in stock: {result.lines.filter((line) => line.restock).map((line) => line.productName).join(', ')}.
                  </p>
                )}
                <div className="form-actions">
                  <button type="button" className="btn btn-secondary" onClick={() => void printSlip()}>
                    <span className="material-symbols-outlined" aria-hidden="true">
                      receipt
                    </span>
                    Print return slip
                  </button>
                </div>
                {slipNotice !== null && <p className="hint" role="status">{slipNotice}</p>}
              </div>
            )}
          </section>

          {sale.vatEnabled && (
            <section className="card" aria-labelledby="invoice-heading">
              <h2 className="section-title" id="invoice-heading">
                Tax invoice
              </h2>
              <p className="card-lead">
                VAT {bpsToPercent(sale.vatRateBps)}% sale. A tax invoice needs the buyer&apos;s name and
                address. The buyer&apos;s TIN is optional. The Owner must confirm the invoice format in Settings first.
              </p>
              {invoiceError !== null && <Alert kind="error" message={invoiceError} />}
              {invoiceNotice !== null && <Alert kind="success" message={invoiceNotice} />}
              {invoice !== null ? (
                <div className="form-stack">
                  <p className="card-lead">
                    Serial <strong>{invoice.serial}</strong> · Buyer {invoice.purchaser.name} · Total{' '}
                    {formatCents(invoice.totalCents)}
                  </p>
                  <div className="form-actions">
                    <button type="button" className="btn btn-secondary" disabled={invoiceBusy} onClick={() => void printInvoice()}>
                      <span className="material-symbols-outlined" aria-hidden="true">
                        print
                      </span>
                      Print tax invoice
                    </button>
                  </div>
                </div>
              ) : (
                <form className="form-stack" onSubmit={(event) => void issueInvoice(event)} noValidate>
                  <div className="form-grid-two">
                    <div className="field">
                      <label htmlFor="buyer-tin">Buyer TIN (optional)</label>
                      <input
                        id="buyer-tin"
                        className="input"
                        inputMode="numeric"
                        maxLength={9}
                        value={buyer.tin}
                        onChange={(event) => setBuyer({ ...buyer, tin: event.target.value })}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="buyer-name">Buyer name</label>
                      <input
                        id="buyer-name"
                        className="input"
                        value={buyer.name}
                        onChange={(event) => setBuyer({ ...buyer, name: event.target.value })}
                      />
                    </div>
                    <div className="field field-span">
                      <label htmlFor="buyer-address">Buyer address</label>
                      <input
                        id="buyer-address"
                        className="input"
                        value={buyer.address}
                        onChange={(event) => setBuyer({ ...buyer, address: event.target.value })}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="buyer-phone">Buyer telephone (optional)</label>
                      <input
                        id="buyer-phone"
                        className="input"
                        value={buyer.phone}
                        onChange={(event) => setBuyer({ ...buyer, phone: event.target.value })}
                      />
                    </div>
                  </div>
                  <div className="form-actions">
                    <button type="submit" className="btn btn-primary" disabled={invoiceBusy}>
                      Issue tax invoice
                    </button>
                  </div>
                </form>
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
}
