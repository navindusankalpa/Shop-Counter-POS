import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  receiptSearchSchema,
  type ReceiptSearchData,
  type RecentSale,
  type SaleHistory,
} from '../shared/billing';
import { formatCents, formatQuantity } from '../shared/money';
import { ErrorAlert } from './alerts';
import { formatDateTime } from './format';

const METHOD_LABELS: Readonly<Record<'cash' | 'card', string>> = {
  cash: 'Cash',
  card: 'Card',
};

interface SearchFields {
  readonly billNumber: string;
  readonly date: string;
  readonly fromTime: string;
  readonly toTime: string;
}

const EMPTY_SEARCH: SearchFields = { billNumber: '', date: '', fromTime: '', toTime: '' };

export function ReceiptsPage(): React.JSX.Element {
  const [fields, setFields] = useState<SearchFields>(EMPTY_SEARCH);
  const [sales, setSales] = useState<RecentSale[] | null>(null);
  const [searched, setSearched] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [openSaleId, setOpenSaleId] = useState<number | null>(null);

  const load = useCallback(async (search: ReceiptSearchData | null): Promise<void> => {
    setLoadError(null);
    try {
      const response = await window.pos.billingListSales(search ?? {});
      if (response.ok) {
        setSales(response.data);
        setSearched(search !== null);
      } else {
        setLoadError(response.error.message);
      }
    } catch {
      setLoadError('The secure connection to the app is unavailable. Please try again.');
    }
  }, []);

  useEffect(() => {
    void load(null);
  }, [load]);

  function handleSearch(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const parsed = receiptSearchSchema.safeParse(fields);
    if (!parsed.success) {
      setLoadError(parsed.error.issues[0]?.message ?? 'Check the search fields.');
      return;
    }
    const empty =
      parsed.data.billNumber === '' &&
      parsed.data.date === '' &&
      parsed.data.fromTime === '' &&
      parsed.data.toTime === '';
    void load(empty ? null : parsed.data);
  }

  function clearSearch(): void {
    setFields(EMPTY_SEARCH);
    void load(null);
  }

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Receipts</h1>
          <p>
            {searched
              ? `${sales?.length ?? 0} matching bills, from the whole database.`
              : 'The 200 most recent bills, newest first. Search to find any bill.'}
          </p>
        </div>
      </div>

      <section className="card" aria-label="Search receipts">
        <form className="receipt-search" onSubmit={handleSearch} role="search">
          <div className="field">
            <label htmlFor="receipt-search-bill">Bill ID</label>
            <input
              id="receipt-search-bill"
              className="input"
              autoComplete="off"
              spellCheck={false}
              placeholder="for example B-000482 or 000482"
              value={fields.billNumber}
              onChange={(event) => setFields({ ...fields, billNumber: event.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="receipt-search-date">Date</label>
            <input
              id="receipt-search-date"
              className="input"
              type="date"
              value={fields.date}
              onChange={(event) => setFields({ ...fields, date: event.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="receipt-search-from">From time</label>
            <input
              id="receipt-search-from"
              className="input"
              type="time"
              value={fields.fromTime}
              onChange={(event) => setFields({ ...fields, fromTime: event.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="receipt-search-to">To time</label>
            <input
              id="receipt-search-to"
              className="input"
              type="time"
              value={fields.toTime}
              onChange={(event) => setFields({ ...fields, toTime: event.target.value })}
            />
          </div>
          <div className="receipt-search-actions">
            <button type="submit" className="btn btn-primary">
              <span className="material-symbols-outlined" aria-hidden="true">
                search
              </span>
              Search
            </button>
            <button type="button" className="btn btn-secondary" onClick={clearSearch}>
              Show recent
            </button>
          </div>
        </form>
      </section>

      {loadError !== null && <ErrorAlert message={loadError} />}

      <section className="card" aria-label="Past receipts">
        {sales === null && loadError === null && <p className="card-lead">Loading receipts…</p>}
        {sales !== null && sales.length === 0 && (
          <div className="empty-state">
            <span className="material-symbols-outlined" aria-hidden="true">
              receipt_long
            </span>
            <h2 className="section-title">{searched ? 'No bills match' : 'No bills yet'}</h2>
            <p className="card-lead">
              {searched ? 'Try another bill ID, date or time.' : 'Bills appear here after the first sale.'}
            </p>
          </div>
        )}
        {sales !== null && sales.length > 0 && (
          <div className="table-wrap">
            <table className="line-table receipt-table">
              <thead>
                <tr>
                  <th scope="col">Time</th>
                  <th scope="col">Bill ID</th>
                  <th scope="col">Cashier</th>
                  <th scope="col" className="num">
                    Total
                  </th>
                  <th scope="col">Cancelled</th>
                </tr>
              </thead>
              <tbody>
                {sales.map((sale) => (
                  <tr key={sale.saleId}>
                    <td>{formatDateTime(sale.soldAt)}</td>
                    <td>
                      <button
                        type="button"
                        className="btn-link"
                        aria-label={`View bill ${sale.billNumber}`}
                        onClick={() => setOpenSaleId(sale.saleId)}
                      >
                        {sale.billNumber}
                      </button>
                    </td>
                    <td>{sale.cashierName}</td>
                    <td className="num line-amount">{formatCents(sale.totalCents)}</td>
                    <td>{sale.cancelReason ?? '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {openSaleId !== null && (
        <ReceiptDetailDialog saleId={openSaleId} onClose={() => setOpenSaleId(null)} />
      )}
    </div>
  );
}

function ReceiptDetailDialog({
  saleId,
  onClose,
}: {
  readonly saleId: number;
  readonly onClose: () => void;
}): React.JSX.Element {
  const [history, setHistory] = useState<SaleHistory | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    window.pos
      .billingGetSale({ saleId })
      .then((response) => {
        if (!active) {
          return;
        }
        if (response.ok) {
          setHistory(response.data);
        } else {
          setError(response.error.message);
        }
      })
      .catch(() => {
        if (active) {
          setError('The secure connection to the app is unavailable. Please try again.');
        }
      });
    return () => {
      active = false;
    };
  }, [saleId]);

  useEffect(() => {
    function handleKey(event: KeyboardEvent): void {
      if (event.key === 'Escape') {
        onClose();
      }
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose]);

  const sale = history?.sale;

  return (
    <div className="modal-backdrop">
      <div className="modal modal-wide" role="dialog" aria-modal="true" aria-labelledby="receipt-title">
        <div className="modal-header">
          <h2 className="section-title" id="receipt-title">
            {sale !== undefined ? `Bill ${sale.billNumber}` : 'Bill'}
          </h2>
          <button type="button" className="btn-icon" aria-label="Close" onClick={onClose}>
            <span className="material-symbols-outlined" aria-hidden="true">
              close
            </span>
          </button>
        </div>

        {error !== null && <ErrorAlert message={error} />}
        {history === null && error === null && <p className="card-lead">Loading bill…</p>}

        {history !== null && sale !== undefined && (
          <div className="form-stack">
            <dl className="about-list">
              <dt>Bill ID</dt>
              <dd>{sale.billNumber}</dd>
              <dt>Check code</dt>
              <dd>{sale.checkCode}</dd>
              <dt>Started</dt>
              <dd>{history.startedAt !== null ? formatDateTime(history.startedAt) : 'Not recorded'}</dd>
              <dt>Finished</dt>
              <dd>{formatDateTime(history.endedAt)}</dd>
              <dt>Cashier</dt>
              <dd>{sale.cashierName}</dd>
              <dt>Cancelled</dt>
              <dd>{history.cancelReason ?? '-'}</dd>
            </dl>

            <div className="table-wrap">
              <table className="line-table receipt-table">
                <thead>
                  <tr>
                    <th scope="col">Item</th>
                    <th scope="col">Qty</th>
                    <th scope="col">Price</th>
                    <th scope="col">Discount</th>
                    <th scope="col" className="num">
                      Amount
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {sale.lines.map((line, index) => (
                    <tr key={`${line.productId}-${index}`}>
                      <td>
                        <span className="line-name">{line.productName}</span>
                        {line.vatExempt && <span className="cell-sub">VAT exempt</span>}
                      </td>
                      <td>
                        {formatQuantity(line.quantityThousandths)} {line.unit}
                      </td>
                      <td>{formatCents(line.listPriceCents)}</td>
                      <td>
                        {line.itemDiscountCents + line.billDiscountCents > 0
                          ? `−${formatCents(line.itemDiscountCents + line.billDiscountCents)}`
                          : '-'}
                      </td>
                      <td className="num line-amount">{formatCents(line.totalCents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <dl className="about-list">
              <dt>Subtotal</dt>
              <dd>{formatCents(sale.grossCents)}</dd>
              {sale.discountTotalCents > 0 && (
                <>
                  <dt>Discounts</dt>
                  <dd>−{formatCents(sale.discountTotalCents)}</dd>
                </>
              )}
              {sale.vatEnabled && (
                <>
                  <dt>Value excluding VAT</dt>
                  <dd>{formatCents(sale.valueExcludingVatCents)}</dd>
                  <dt>VAT at {sale.vatRateBps / 100}%</dt>
                  <dd>{formatCents(sale.vatCents)}</dd>
                </>
              )}
              <dt>Total</dt>
              <dd>
                <strong>{formatCents(sale.totalCents)}</strong>
              </dd>
            </dl>

            <div className="table-wrap">
              <table className="line-table receipt-table">
                <thead>
                  <tr>
                    <th scope="col">Payment</th>
                    <th scope="col" className="num">
                      Amount
                    </th>
                    <th scope="col" className="num">
                      Given
                    </th>
                    <th scope="col" className="num">
                      Change
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {sale.payments.map((payment) => (
                    <tr key={payment.method}>
                      <td>{METHOD_LABELS[payment.method]}</td>
                      <td className="num">{formatCents(payment.amountCents)}</td>
                      <td className="num">
                        {payment.tenderedCents !== null ? formatCents(payment.tenderedCents) : '-'}
                      </td>
                      <td className="num">{formatCents(payment.changeCents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
