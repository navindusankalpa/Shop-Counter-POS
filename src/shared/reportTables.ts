import { formatQuantity } from './money';
import { rupees, toCsv, type CsvCell } from './reports';
import type {
  PeriodFigures,
  ProductFigures,
  StockFigures,
  VatFigures,
} from './reportFigures';

/** How a column is shown on screen and in the PDF. CSV always keeps the raw value. */
export type ColumnFormat = 'text' | 'money' | 'number';

/** A report as shown on screen: the same tables the CSV and PDF files are made from. */
export interface ReportPage {
  readonly title: string;
  readonly subtitle: string;
  readonly tables: readonly ReportTable[];
}

/**
 * A report table. Money is in rupees (numbers), so the same rows feed the screen,
 * the CSV files and the PDF without a second calculation.
 */
export interface ReportTable {
  readonly name: string;
  readonly title: string;
  readonly headers: readonly string[];
  readonly formats: readonly ColumnFormat[];
  readonly rows: readonly (readonly CsvCell[])[];
}

export function moneyTable(
  name: string,
  title: string,
  rows: readonly (readonly [string, CsvCell])[],
  valueHeader = 'Value (Rs.)',
): ReportTable {
  return {
    name,
    title,
    headers: ['Measure', valueHeader],
    formats: ['text', 'money'],
    rows: rows.map(([label, value]) => [label, value]),
  };
}

/** Money summary for a period. Counts are in their own table, so each column has one format. */
export function summaryTable(figures: PeriodFigures, canViewCost: boolean): ReportTable {
  const rows: (readonly [string, CsvCell])[] = [
    ['Sales (incl. VAT)', rupees(figures.salesCents)],
    ['Average bill', rupees(figures.averageBillCents)],
    ['Discounts given', rupees(figures.discountCents)],
    ['Returns (refunds)', rupees(figures.returnsCents)],
    ['Net sales (incl. VAT)', rupees(figures.netSalesCents)],
    ['VAT on sales', rupees(figures.salesVatCents)],
    ['VAT on returns', rupees(figures.returnsVatCents)],
    ['Net VAT', rupees(figures.netVatCents)],
    ['Net sales excluding VAT', rupees(figures.netExcludingVatCents)],
    ['Cash sales', rupees(figures.cashSalesCents)],
    ['Cash refunds', rupees(figures.cashRefundsCents)],
    ['Cash after refunds', rupees(figures.cashAfterRefundsCents)],
    ['Card sales', rupees(figures.cardAfterRefundsCents)],
    ['Value of bills cancelled by return', rupees(figures.cancelledValueCents)],
    ['Cash refunded on cancelled bills', rupees(figures.cancelledRefundsCashCents)],
  ];
  if (canViewCost) {
    rows.push(['Cost of goods sold, net of restocked returns', rupees(figures.cogsCents ?? 0)]);
    rows.push(['Gross profit (excluding VAT)', rupees(figures.grossProfitCents ?? 0)]);
  }
  return moneyTable('summary', 'Summary', rows);
}

export function countsTable(figures: PeriodFigures): ReportTable {
  return {
    name: 'counts',
    title: 'Counts',
    headers: ['Measure', 'Number'],
    formats: ['text', 'number'],
    rows: [
      ['Bills', figures.bills],
      ['Returns', figures.returnsCount],
      ['Bills cancelled by return', figures.cancelledBills],
    ],
  };
}

export function dayTable(figures: PeriodFigures): ReportTable {
  return {
    name: 'by_day',
    title: 'Sales by day',
    headers: ['Date', 'Bills', 'Sales (Rs.)', 'Returns (Rs.)', 'Net sales (Rs.)'],
    formats: ['text', 'number', 'money', 'money', 'money'],
    rows: figures.byDay.map((day) => [
      day.date,
      day.bills,
      rupees(day.salesCents),
      rupees(day.returnsCents),
      rupees(day.netSalesCents),
    ]),
  };
}

export function hourTable(figures: PeriodFigures): ReportTable {
  return {
    name: 'by_hour',
    title: 'Sales by hour (Sri Lanka time)',
    headers: ['Hour', 'Bills', 'Sales (Rs.)'],
    formats: ['text', 'number', 'money'],
    rows: figures.byHour.map((hour) => [
      `${String(hour.hour).padStart(2, '0')}:00`,
      hour.bills,
      rupees(hour.salesCents),
    ]),
  };
}

export function productsTable(products: readonly ProductFigures[], canViewCost: boolean): ReportTable {
  const headers = [
    'Product',
    'Units sold',
    'Sales (Rs.)',
    'Units returned',
    'Returns (Rs.)',
    'Net units',
    'Net sales (Rs.)',
    'Net sales excl. VAT (Rs.)',
  ];
  const formats: ColumnFormat[] = ['text', 'number', 'money', 'number', 'money', 'number', 'money', 'money'];
  if (canViewCost) {
    headers.push('Cost of goods (Rs.)', 'Gross profit (Rs.)');
    formats.push('money', 'money');
  }
  return {
    name: 'products',
    title: 'Products',
    headers,
    formats,
    rows: products.map((product) => {
      const row: CsvCell[] = [
        product.name,
        thousandthsToUnits(product.unitsSoldThousandths),
        rupees(product.salesCents),
        thousandthsToUnits(product.unitsReturnedThousandths),
        rupees(product.returnsCents),
        thousandthsToUnits(product.netUnitsThousandths),
        rupees(product.netSalesCents),
        rupees(product.netExcludingVatCents),
      ];
      if (canViewCost) {
        row.push(rupees(product.cogsCents ?? 0), rupees(product.grossProfitCents ?? 0));
      }
      return row;
    }),
  };
}

export function cashierTable(figures: PeriodFigures): ReportTable {
  return {
    name: 'cashiers',
    title: 'Totals by cashier',
    headers: ['Cashier', 'Bills', 'Sales (Rs.)', 'Cash (Rs.)', 'Card (Rs.)'],
    formats: ['text', 'number', 'money', 'money', 'money'],
    rows: figures.cashiers.map((cashier) => [
      cashier.name,
      cashier.bills,
      rupees(cashier.salesCents),
      rupees(cashier.cashCents),
      rupees(cashier.cardCents),
    ]),
  };
}

export function returnersTable(figures: PeriodFigures): ReportTable {
  return {
    name: 'returns_by_person',
    title: 'Returns by person',
    headers: ['Recorded by', 'Returns', 'Refunds (Rs.)'],
    formats: ['text', 'number', 'money'],
    rows: figures.returners.map((item) => [item.name, item.returns, rupees(item.refundCents)]),
  };
}

export function closedDaysTable(figures: PeriodFigures): ReportTable {
  return {
    name: 'day_close',
    title: 'Day close',
    headers: ['Date', 'Expected cash (Rs.)', 'Counted cash (Rs.)', 'Difference (Rs.)', 'Reason', 'Closed by'],
    formats: ['text', 'money', 'money', 'money', 'text', 'text'],
    rows: figures.closedDays.map((day) => [
      day.businessDate,
      rupees(day.expectedCashCents),
      rupees(day.countedCashCents),
      rupees(day.differenceCents),
      day.closeNote,
      day.closedByName,
    ]),
  };
}

/** All tables for a daily, weekly or monthly report. */
export function periodTables(figures: PeriodFigures, canViewCost: boolean): ReportTable[] {
  return [
    summaryTable(figures, canViewCost),
    countsTable(figures),
    dayTable(figures),
    hourTable(figures),
    productsTable(figures.products, canViewCost),
    cashierTable(figures),
    returnersTable(figures),
    closedDaysTable(figures),
  ];
}

export function vatTable(vat: VatFigures): ReportTable {
  return {
    name: 'vat',
    title: 'VAT',
    headers: ['Line', 'Taxable excl. VAT (Rs.)', 'VAT (Rs.)', 'VAT exempt (Rs.)', 'Total (Rs.)'],
    formats: ['text', 'money', 'money', 'money', 'money'],
    rows: [
      [
        'Sales',
        rupees(vat.salesTaxableExcludingVatCents),
        rupees(vat.salesVatCents),
        rupees(vat.salesExemptCents),
        rupees(vat.salesTotalCents),
      ],
      [
        'Returns',
        rupees(vat.returnsTaxableExcludingVatCents),
        rupees(vat.returnsVatCents),
        rupees(vat.returnsExemptCents),
        rupees(vat.returnsTotalCents),
      ],
      [
        'Net',
        rupees(vat.taxableExcludingVatCents),
        rupees(vat.vatCents),
        rupees(vat.exemptCents),
        rupees(vat.totalCents),
      ],
    ],
  };
}

export function stockTable(stock: StockFigures): ReportTable {
  const showCost = stock.totalValueCents !== null;
  const headers = ['Product', 'Unit', 'Stock on hand', 'Low-stock level', 'Low stock'];
  const formats: ColumnFormat[] = ['text', 'text', 'number', 'number', 'text'];
  if (showCost) {
    headers.push('Cost per unit (Rs.)', 'Stock value (Rs.)');
    formats.push('money', 'money');
  }
  return {
    name: 'stock',
    title: 'Stock',
    headers,
    formats,
    rows: stock.lines.map((line) => {
      const row: CsvCell[] = [
        line.name,
        line.unit,
        thousandthsToUnits(line.stockThousandths),
        thousandthsToUnits(line.lowStockLevelThousandths),
        line.low ? 'yes' : 'no',
      ];
      if (showCost) {
        row.push(rupees(line.costCents ?? 0), rupees(line.valueCents ?? 0));
      }
      return row;
    }),
  };
}

function thousandthsToUnits(thousandths: number): number {
  return Number(formatQuantity(thousandths));
}

export function tableToCsv(table: ReportTable): string {
  return toCsv(table.headers, table.rows);
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function formatCell(cell: CsvCell, format: ColumnFormat): string {
  if (cell === null) {
    return '';
  }
  if (typeof cell === 'number') {
    if (format === 'money') {
      return cell.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }
    return cell.toLocaleString('en-US', { maximumFractionDigits: 3 });
  }
  return String(cell);
}

/** Printable HTML for a PDF report. */
export function reportHtml(title: string, subtitle: string, tables: readonly ReportTable[]): string {
  const sections = tables
    .map((table) => {
      const head = table.headers.map((header) => `<th>${escapeHtml(header)}</th>`).join('');
      const body = table.rows
        .map((row) => {
          const cells = row
            .map((cell, index) => {
              const format = table.formats[index] ?? 'text';
              const numeric = format !== 'text';
              return `<td${numeric ? ' class="num"' : ''}>${escapeHtml(formatCell(cell, format))}</td>`;
            })
            .join('');
          return `<tr>${cells}</tr>`;
        })
        .join('');
      return `<section>
  <h2>${escapeHtml(table.title)}</h2>
  <table>
    <thead><tr>${head}</tr></thead>
    <tbody>${body}</tbody>
  </table>
</section>`;
    })
    .join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)}</title>
<style>
  @page { size: A4; margin: 14mm; }
  body { font-family: Arial, sans-serif; color: #111; font-size: 11px; }
  h1 { font-size: 18px; margin: 0 0 2px; }
  .subtitle { color: #555; margin-bottom: 12px; }
  h2 { font-size: 13px; margin: 14px 0 4px; }
  table { width: 100%; border-collapse: collapse; }
  th, td { border: 1px solid #999; padding: 3px 5px; text-align: left; }
  th { background: #eee; }
  .num { text-align: right; white-space: nowrap; }
  .credit { font-size: 8px; color: #555; margin-top: 16px; text-align: center; }
</style>
</head>
<body>
<h1>${escapeHtml(title)}</h1>
<div class="subtitle">${escapeHtml(subtitle)}</div>
${sections}
<p class="credit">** Free POS software by ** github.com/navindusankalpa</p>
</body>
</html>
`;
}
