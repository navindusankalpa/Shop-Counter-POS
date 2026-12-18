import { useCallback, useEffect, useMemo, useState } from 'react';
import type { DashboardView } from '../shared/reportFigures';
import type { ExportResult, ReportSelectionInput } from '../shared/reports';
import { colomboDate, rupees, type CsvCell } from '../shared/reports';
import { formatCell, type ReportPage, type ReportTable } from '../shared/reportTables';
import { formatCents, formatQuantity } from '../shared/money';
import type { IpcResult } from '../shared/ipc';
import { ErrorAlert, SuccessAlert } from './alerts';
import { ChartPanel } from './charts';
import { changeOf, dashboardInsights, type Change } from '../shared/reportInsights';

type DashboardPeriod = 'today' | 'week' | 'month';
type ReportKind = ReportSelectionInput['kind'];

const DASHBOARD_PERIODS: readonly { readonly id: DashboardPeriod; readonly label: string }[] = [
  { id: 'today', label: 'Today' },
  { id: 'week', label: 'This week' },
  { id: 'month', label: 'This month' },
];

const REPORT_KINDS: readonly { readonly id: ReportKind; readonly label: string }[] = [
  { id: 'daily', label: 'Daily' },
  { id: 'weekly', label: 'Weekly' },
  { id: 'monthly', label: 'Monthly' },
  { id: 'products', label: 'Products' },
  { id: 'vat', label: 'VAT' },
  { id: 'stock', label: 'Stock' },
];

const CHART_GRID = { left: 70, right: 24, top: 44, bottom: 36, containLabel: true };

function today(): string {
  return colomboDate(new Date().toISOString());
}

function monthStart(date: string): string {
  return `${date.slice(0, 8)}01`;
}

function num(cell: CsvCell | undefined): number {
  return typeof cell === 'number' ? cell : Number(cell ?? 0) || 0;
}

function axisValue(value: number): string {
  return value.toLocaleString('en-US');
}

type Loaded<T> =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly data: T }
  | { readonly kind: 'error'; readonly message: string };

function useCall<T>(run: () => Promise<IpcResult<T>>, key: string): Loaded<T> {
  const [state, setState] = useState<Loaded<T>>({ kind: 'loading' });
  useEffect(() => {
    let active = true;
    setState({ kind: 'loading' });
    run()
      .then((result) => {
        if (active) {
          setState(result.ok ? { kind: 'ready', data: result.data } : { kind: 'error', message: result.error.message });
        }
      })
      .catch(() => {
        if (active) {
          setState({ kind: 'error', message: 'The secure connection to the app is unavailable. Please try again.' });
        }
      });
    return () => {
      active = false;
    };
  }, [key]);
  return state;
}

export function DashboardPage(): React.JSX.Element {
  const [period, setPeriod] = useState<DashboardPeriod>('today');
  const state = useCall<DashboardView>(() => window.pos.dashboardGet({ period }), period);

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Dashboard</h1>
          <p>Sales for the period so far. Figures match the Reports screen and the exports.</p>
        </div>
        <div className="segmented" role="group" aria-label="Period">
          {DASHBOARD_PERIODS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={period === item.id ? 'segmented-item segmented-item-current' : 'segmented-item'}
              aria-pressed={period === item.id}
              onClick={() => setPeriod(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {state.kind === 'loading' && (
        <div className="card">
          <p className="card-lead">Loading the dashboard.</p>
        </div>
      )}
      {state.kind === 'error' && <ErrorAlert message={state.message} />}
      {state.kind === 'ready' && <DashboardBody view={state.data} />}
    </div>
  );
}

function DashboardBody({ view }: { readonly view: DashboardView }): React.JSX.Element {
  const { figures, topProducts, stock, comparison } = view;
  const previous = comparison.previous;
  const showCost = figures.grossProfitCents !== null && previous.grossProfitCents !== null;
  const hourly = view.period === 'today';
  const elapsedMs = Date.parse(comparison.previousEndIso) - Date.parse(comparison.previousStartIso);
  const elapsedHours = Math.max(1, Math.ceil(elapsedMs / 3_600_000));
  const elapsedDays = Math.max(1, Math.ceil(elapsedMs / 86_400_000));

  const comparisonChart = useMemo(() => {
    if (hourly) {
      const hours = figures.byHour.slice(0, elapsedHours);
      return {
        label: 'Today against the same time yesterday, by hour',
        option: {
          tooltip: { trigger: 'axis' },
          legend: { top: 0 },
          grid: CHART_GRID,
          xAxis: { type: 'category', data: hours.map((hour) => `${String(hour.hour).padStart(2, '0')}:00`) },
          yAxis: { type: 'value', axisLabel: { formatter: axisValue } },
          series: [
            {
              name: 'Today (Rs.)',
              type: 'bar',
              data: hours.map((hour) => rupees(hour.salesCents)),
              itemStyle: { color: '#0B6E69' },
            },
            {
              name: 'Same time yesterday (Rs.)',
              type: 'line',
              data: previous.byHour.slice(0, elapsedHours).map((hour) => rupees(hour.salesCents)),
              itemStyle: { color: '#8A5300' },
            },
          ],
        },
      };
    }
    const days = figures.byDay.slice(0, elapsedDays);
    const label =
      view.period === 'week' ? 'This week against the same days last week' : 'This month against the same days last month';
    return {
      label,
      option: {
        tooltip: { trigger: 'axis' },
        legend: { top: 0 },
        grid: CHART_GRID,
        xAxis: { type: 'category', data: days.map((day) => day.date.slice(5)) },
        yAxis: { type: 'value', axisLabel: { formatter: axisValue } },
        series: [
          {
            name: 'This period, net (Rs.)',
            type: 'bar',
            data: days.map((day) => rupees(day.netSalesCents)),
            itemStyle: { color: '#0B6E69' },
          },
          {
            name: 'Same days last period, net (Rs.)',
            type: 'line',
            data: previous.byDay.slice(0, elapsedDays).map((day) => rupees(day.netSalesCents)),
            itemStyle: { color: '#8A5300' },
          },
        ],
      },
    };
  }, [figures, previous, hourly, elapsedHours, elapsedDays, view.period]);

  const paymentOption = useMemo(
    () => ({
      tooltip: { trigger: 'item', formatter: '{b}: Rs. {c} ({d}%)' },
      legend: { bottom: 0 },
      series: [
        {
          name: 'Cash and card after refunds',
          type: 'pie',
          radius: ['45%', '70%'],
          center: ['50%', '45%'],
          data: [
            { name: 'Cash', value: rupees(figures.cashAfterRefundsCents), itemStyle: { color: '#1E6B34' } },
            { name: 'Card', value: rupees(figures.cardAfterRefundsCents), itemStyle: { color: '#14213D' } },
          ],
        },
      ],
    }),
    [figures],
  );

  const productOption = useMemo(
    () => ({
      tooltip: { trigger: 'axis' },
      grid: CHART_GRID,
      xAxis: { type: 'value', axisLabel: { formatter: axisValue } },
      yAxis: {
        type: 'category',
        inverse: true,
        data: topProducts.map((product) => product.name),
      },
      series: [
        {
          name: 'Net sales (Rs.)',
          type: 'bar',
          data: topProducts.map((product) => rupees(product.netSalesCents)),
          itemStyle: { color: '#0B6E69' },
        },
      ],
    }),
    [topProducts],
  );

  const insights = dashboardInsights(view);
  const lowStock = stock.lines.filter((line) => line.low);
  const basis = comparison.label.toLowerCase();

  return (
    <>
      <div className="kpi-grid">
        <Kpi
          label="Net sales"
          value={formatCents(figures.netSalesCents)}
          change={changeOf(figures.netSalesCents, previous.netSalesCents)}
          basis={basis}
          previousText={formatCents(previous.netSalesCents)}
        />
        <Kpi
          label="Bills"
          value={String(figures.bills)}
          change={changeOf(figures.bills, previous.bills)}
          basis={basis}
          previousText={String(previous.bills)}
        />
        <Kpi
          label="Average bill"
          value={formatCents(figures.averageBillCents)}
          change={changeOf(figures.averageBillCents, previous.averageBillCents)}
          basis={basis}
          previousText={formatCents(previous.averageBillCents)}
        />
        <Kpi
          label="Returns"
          value={formatCents(figures.returnsCents)}
          detail={`${figures.returnsCount} return(s)`}
          change={changeOf(figures.returnsCents, previous.returnsCents)}
          basis={basis}
          previousText={formatCents(previous.returnsCents)}
          returnsKpi
        />
        <Kpi
          label="Cash after refunds"
          value={formatCents(figures.cashAfterRefundsCents)}
          change={changeOf(figures.cashAfterRefundsCents, previous.cashAfterRefundsCents)}
          basis={basis}
          previousText={formatCents(previous.cashAfterRefundsCents)}
        />
        <Kpi
          label="Card sales"
          value={formatCents(figures.cardAfterRefundsCents)}
          change={changeOf(figures.cardAfterRefundsCents, previous.cardAfterRefundsCents)}
          basis={basis}
          previousText={formatCents(previous.cardAfterRefundsCents)}
        />
        {showCost && figures.grossProfitCents !== null && previous.grossProfitCents !== null && (
          <Kpi
            label="Gross profit"
            value={formatCents(figures.grossProfitCents)}
            detail="Excluding VAT"
            change={changeOf(figures.grossProfitCents, previous.grossProfitCents)}
            basis={basis}
            previousText={formatCents(previous.grossProfitCents)}
          />
        )}
        {view.projectedNetSalesCents !== null && (
          <Kpi
            label={`Projected ${view.period === 'today' ? 'day' : view.period === 'week' ? 'week' : 'month'} net`}
            value={formatCents(view.projectedNetSalesCents)}
            detail="Estimate from sales so far"
          />
        )}
      </div>

      <section className="card" aria-labelledby="dash-insights">
        <h2 className="section-title" id="dash-insights">What stands out</h2>
        {insights.length === 0 ? (
          <p className="card-lead">Nothing unusual yet. Figures appear as sales are made.</p>
        ) : (
          <ul className="insight-list">
            {insights.map((text) => (
              <li key={text}>
                <span className="material-symbols-outlined" aria-hidden="true">insights</span>
                <span>{text}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="chart-grid">
        <ChartPanel title={comparisonChart.label} label={comparisonChart.label} option={comparisonChart.option} height={400} wide />
        <ChartPanel title="Cash and card" label="Cash and card split after refunds" option={paymentOption} height={340} />
        {topProducts.length === 0 ? (
          <section className="card chart-card-wide" aria-label="Top products">
            <h2 className="section-title">Top products</h2>
            <p className="card-lead">No product sales in this period.</p>
          </section>
        ) : (
          <ChartPanel
            title="Top products"
            label="Top products by net sales"
            option={productOption}
            height={Math.max(380, topProducts.length * 48 + 80)}
            wide
          />
        )}
      </div>

      <section className="card" aria-labelledby="dash-low-stock">
        <h2 className="section-title" id="dash-low-stock">Low stock</h2>
        {lowStock.length === 0 ? (
          <p className="card-lead">No products are at or below their low-stock level.</p>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Product</th>
                  <th scope="col" className="num-cell">Stock on hand</th>
                  <th scope="col" className="num-cell">Low-stock level</th>
                </tr>
              </thead>
              <tbody>
                {lowStock.map((line) => (
                  <tr key={line.productId}>
                    <td>{line.name}</td>
                    <td className="num-cell">{`${formatQuantity(line.stockThousandths)} ${line.unit}`}</td>
                    <td className="num-cell">{formatQuantity(line.lowStockLevelThousandths)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {stock.totalValueCents !== null && (
          <p className="card-lead">Stock value at cost: <strong>{formatCents(stock.totalValueCents)}</strong></p>
        )}
      </section>
    </>
  );
}

interface KpiProps {
  readonly label: string;
  readonly value: string;
  readonly detail?: string;
  readonly change?: Change;
  readonly basis?: string;
  readonly previousText?: string | undefined;
  /** For returns, a rise is bad news, so it is not coloured green. */
  readonly returnsKpi?: boolean;
}

function Kpi({ label, value, detail, change, basis, previousText, returnsKpi = false }: KpiProps): React.JSX.Element {
  return (
    <div className="kpi-card">
      <div className="kpi-label">{label}</div>
      <div className="kpi-value">{value}</div>
      {change !== undefined && basis !== undefined && (
        <ChangeLine change={change} basis={basis} previousText={previousText} returnsKpi={returnsKpi} />
      )}
      {detail !== undefined && <div className="kpi-detail">{detail}</div>}
    </div>
  );
}

function ChangeLine({
  change,
  basis,
  previousText,
  returnsKpi,
}: {
  readonly change: Change;
  readonly basis: string;
  readonly previousText: string | undefined;
  readonly returnsKpi: boolean;
}): React.JSX.Element {
  if (change.direction === 'none') {
    return <div className="kpi-change kpi-change-level">No change ({basis})</div>;
  }
  if (change.direction === 'new') {
    return <div className="kpi-change kpi-change-level">New: nothing {basis} to compare with</div>;
  }
  if (change.direction === 'level') {
    return <div className="kpi-change kpi-change-level">Level with {basis}</div>;
  }
  const up = change.direction === 'up';
  const tone = returnsKpi ? (up ? 'kpi-change-bad' : 'kpi-change-good') : up ? 'kpi-change-good' : 'kpi-change-bad';
  return (
    <div className={`kpi-change ${tone}`}>
      {up ? '▲' : '▼'} {Math.abs(change.percent ?? 0)}% vs {basis}
      {previousText !== undefined && <span className="kpi-previous"> (was {previousText})</span>}
    </div>
  );
}

interface ReportChart {
  readonly key: string;
  readonly label: string;
  readonly height: number;
  readonly option: Record<string, unknown>;
}

/** Charts are drawn from the same tables as the CSV and PDF files, so the numbers always agree. */
function chartsFor(page: ReportPage): ReportChart[] {
  const charts: ReportChart[] = [];
  for (const table of page.tables) {
    const chart = chartForTable(table);
    if (chart) {
      charts.push(chart);
    }
  }
  return charts;
}

function chartForTable(table: ReportTable): ReportChart | null {
  const rows = table.rows;
  const index = (header: string): number => table.headers.indexOf(header);
  const names = rows.map((row) => String(row[0] ?? ''));
  const axis = { type: 'value', axisLabel: { formatter: axisValue } };

  switch (table.name) {
    case 'by_day':
      return {
        key: table.name,
        label: 'Sales, returns and net sales by day',
        height: 440,
        option: {
          tooltip: { trigger: 'axis' },
          legend: { top: 0 },
          grid: CHART_GRID,
          xAxis: { type: 'category', data: names },
          yAxis: axis,
          series: [
            { name: 'Sales (Rs.)', type: 'bar', data: rows.map((row) => num(row[2])), itemStyle: { color: '#0B6E69' } },
            { name: 'Returns (Rs.)', type: 'bar', data: rows.map((row) => num(row[3])), itemStyle: { color: '#B3261E' } },
            { name: 'Net sales (Rs.)', type: 'line', data: rows.map((row) => num(row[4])), itemStyle: { color: '#14213D' } },
          ],
        },
      };
    case 'by_hour':
      return {
        key: table.name,
        label: 'Sales by hour',
        height: 400,
        option: {
          tooltip: { trigger: 'axis' },
          grid: CHART_GRID,
          xAxis: { type: 'category', data: names },
          yAxis: axis,
          series: [{ name: 'Sales (Rs.)', type: 'bar', data: rows.map((row) => num(row[2])), itemStyle: { color: '#0B6E69' } }],
        },
      };
    case 'products': {
      const exclIndex = index('Net sales excl. VAT (Rs.)');
      const profitIndex = index('Gross profit (Rs.)');
      const series: Record<string, unknown>[] = [
        { name: 'Net sales excl. VAT (Rs.)', type: 'bar', data: rows.map((row) => num(row[exclIndex])), itemStyle: { color: '#0B6E69' } },
      ];
      if (profitIndex >= 0) {
        series.push({ name: 'Gross profit (Rs.)', type: 'bar', data: rows.map((row) => num(row[profitIndex])), itemStyle: { color: '#8A5300' } });
      }
      return {
        key: table.name,
        label: 'Products by net sales and gross profit',
        height: Math.max(420, rows.length * 60 + 120),
        option: {
          tooltip: { trigger: 'axis' },
          legend: { top: 0 },
          grid: CHART_GRID,
          xAxis: axis,
          yAxis: { type: 'category', inverse: true, data: names },
          series,
        },
      };
    }
    case 'cashiers':
      return {
        key: table.name,
        label: 'Sales by cashier, cash and card',
        height: 400,
        option: {
          tooltip: { trigger: 'axis' },
          legend: { top: 0 },
          grid: CHART_GRID,
          xAxis: { type: 'category', data: names },
          yAxis: axis,
          series: [
            { name: 'Cash (Rs.)', type: 'bar', stack: 'total', data: rows.map((row) => num(row[3])), itemStyle: { color: '#1E6B34' } },
            { name: 'Card (Rs.)', type: 'bar', stack: 'total', data: rows.map((row) => num(row[4])), itemStyle: { color: '#14213D' } },
          ],
        },
      };
    case 'vat':
      return {
        key: table.name,
        label: 'VAT split of sales, returns and net',
        height: 400,
        option: {
          tooltip: { trigger: 'axis' },
          legend: { top: 0 },
          grid: CHART_GRID,
          xAxis: { type: 'category', data: names },
          yAxis: axis,
          series: [
            { name: 'Taxable excl. VAT (Rs.)', type: 'bar', data: rows.map((row) => num(row[1])), itemStyle: { color: '#0B6E69' } },
            { name: 'VAT (Rs.)', type: 'bar', data: rows.map((row) => num(row[2])), itemStyle: { color: '#8A5300' } },
            { name: 'VAT exempt (Rs.)', type: 'bar', data: rows.map((row) => num(row[3])), itemStyle: { color: '#566270' } },
          ],
        },
      };
    case 'stock': {
      const valueIndex = index('Stock value (Rs.)');
      if (valueIndex < 0) {
        return null;
      }
      return {
        key: table.name,
        label: 'Stock value by product',
        height: Math.max(400, rows.length * 48 + 120),
        option: {
          tooltip: { trigger: 'axis' },
          grid: CHART_GRID,
          xAxis: axis,
          yAxis: { type: 'category', inverse: true, data: names },
          series: [{ name: 'Stock value (Rs.)', type: 'bar', data: rows.map((row) => num(row[valueIndex])), itemStyle: { color: '#0B6E69' } }],
        },
      };
    }
    default:
      return null;
  }
}

function ReportTableView({ table }: { readonly table: ReportTable }): React.JSX.Element {
  if (table.rows.length === 0) {
    return <p className="card-lead">Nothing to show for this period.</p>;
  }
  return (
    <div className="table-wrap">
      <table className="data-table report-table">
        <thead>
          <tr>
            {table.headers.map((header, column) => (
              <th key={header} scope="col" className={table.formats[column] === 'text' ? undefined : 'num-cell'}>
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {row.map((cell, column) => {
                const format = table.formats[column] ?? 'text';
                return (
                  <td key={column} className={format === 'text' ? undefined : 'num-cell'}>
                    {formatCell(cell, format)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ReportsPage(): React.JSX.Element {
  const [kind, setKind] = useState<ReportKind>('daily');
  const [day, setDay] = useState(today);
  const [month, setMonth] = useState(() => today().slice(0, 7));
  const [from, setFrom] = useState(() => monthStart(today()));
  const [to, setTo] = useState(today);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportMessage, setExportMessage] = useState<string | null>(null);
  const [biFrom, setBiFrom] = useState(() => monthStart(today()));
  const [biTo, setBiTo] = useState(today);

  const selection = useMemo((): ReportSelectionInput => {
    if (kind === 'monthly') {
      return { kind, date: month };
    }
    if (kind === 'products' || kind === 'vat') {
      return { kind, date: from, to };
    }
    return { kind, date: day };
  }, [kind, day, month, from, to]);
  const selectionKey = JSON.stringify(selection);

  const state = useCall<ReportPage>(
    () => window.pos.reportsGet(JSON.parse(selectionKey) as ReportSelectionInput),
    selectionKey,
  );

  const runExport = useCallback(
    async (run: () => Promise<IpcResult<ExportResult>>): Promise<void> => {
      setExportError(null);
      setExportMessage(null);
      setExportBusy(true);
      try {
        const result = await run();
        if (!result.ok) {
          setExportError(result.error.message);
        } else if (!result.data.cancelled) {
          const count = result.data.paths.length;
          setExportMessage(`Saved ${count} file${count === 1 ? '' : 's'}. First file: ${result.data.paths[0] ?? ''}`);
        }
      } catch {
        setExportError('The secure connection to the app is unavailable. Please try again.');
      } finally {
        setExportBusy(false);
      }
    },
    [],
  );

  const biRangeValid = biTo >= biFrom;

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Reports</h1>
          <p>
            Daily, weekly and monthly sales, products, VAT and stock. Export as CSV or PDF, or as flat
            files for Power BI.
          </p>
        </div>
      </div>

      <section className="card report-toolbar" aria-label="Report settings">
        <div className="segmented" role="group" aria-label="Report">
          {REPORT_KINDS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={kind === item.id ? 'segmented-item segmented-item-current' : 'segmented-item'}
              aria-pressed={kind === item.id}
              onClick={() => setKind(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="report-dates">
          {(kind === 'daily' || kind === 'weekly' || kind === 'stock') && (
            <div className="field">
              <label htmlFor="report-day">{kind === 'weekly' ? 'Any day in the week' : 'Date'}</label>
              <input id="report-day" className="input" type="date" value={day} onChange={(event) => setDay(event.target.value)} />
            </div>
          )}
          {kind === 'monthly' && (
            <div className="field">
              <label htmlFor="report-month">Month</label>
              <input id="report-month" className="input" type="month" value={month} onChange={(event) => setMonth(event.target.value)} />
            </div>
          )}
          {(kind === 'products' || kind === 'vat') && (
            <>
              <div className="field">
                <label htmlFor="report-from">From</label>
                <input id="report-from" className="input" type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="report-to">To</label>
                <input id="report-to" className="input" type="date" value={to} onChange={(event) => setTo(event.target.value)} />
              </div>
            </>
          )}
        </div>

        <div className="export-row">
          <button type="button" className="btn btn-secondary" disabled={exportBusy} onClick={() => void runExport(() => window.pos.reportsExportCsv(selection))}>
            <span className="material-symbols-outlined" aria-hidden="true">table_view</span>
            Export CSV
          </button>
          <button type="button" className="btn btn-secondary" disabled={exportBusy} onClick={() => void runExport(() => window.pos.reportsExportPdf(selection))}>
            <span className="material-symbols-outlined" aria-hidden="true">picture_as_pdf</span>
            Export PDF
          </button>
        </div>
      </section>

      {exportError !== null && <ErrorAlert message={exportError} />}
      {exportMessage !== null && <SuccessAlert message={exportMessage} />}

      {state.kind === 'loading' && (
        <div className="card">
          <p className="card-lead">Loading the report.</p>
        </div>
      )}
      {state.kind === 'error' && <ErrorAlert message={state.message} />}
      {state.kind === 'ready' && (
        <>
          <section className="card">
            <h2 className="section-title">{state.data.title}</h2>
            <p className="card-lead">{state.data.subtitle}</p>
          </section>
          <div className="chart-grid">
            {chartsFor(state.data).map((chart) => (
    <ChartPanel key={chart.key} title={chart.label} label={chart.label} option={chart.option} height={chart.height} wide />
            ))}
          </div>
          {state.data.tables.map((table) => (
            <section key={table.name} className="card" aria-labelledby={`table-${table.name}`}>
              <h2 className="section-title" id={`table-${table.name}`}>{table.title}</h2>
              <ReportTableView table={table} />
            </section>
          ))}
        </>
      )}

      <section className="card" aria-labelledby="powerbi-heading">
        <h2 className="section-title" id="powerbi-heading">Power BI data</h2>
        <p className="card-lead">
          Writes one flat CSV per table for the chosen dates: sales, sale lines, payments, returns,
          return lines, cash movements, stock movements, products, business days and a data dictionary.
          Each file is UTF-8 with a byte-order mark, so Power BI reads the Rs. and text correctly.
          Cost columns are included only for users who can see cost prices.
        </p>
        <div className="report-dates">
          <div className="field">
            <label htmlFor="powerbi-from">From</label>
            <input id="powerbi-from" className="input" type="date" value={biFrom} onChange={(event) => setBiFrom(event.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="powerbi-to">To (inclusive)</label>
            <input id="powerbi-to" className="input" type="date" value={biTo} onChange={(event) => setBiTo(event.target.value)} />
            {!biRangeValid && <span className="hint">The end date must be on or after the start date.</span>}
          </div>
        </div>
        <div className="form-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={exportBusy || !biRangeValid}
            onClick={() => void runExport(() => window.pos.reportsExportPowerBi({ from: biFrom, to: biTo }))}
          >
            <span className="material-symbols-outlined" aria-hidden="true">download</span>
            Export Power BI files
          </button>
        </div>
      </section>
    </div>
  );
}
