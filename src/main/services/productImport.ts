import {
  isValidProductBarcode,
  shortenReceiptName,
  type ProductImportError,
  type ProductImportPreview,
  type ProductImportRow,
} from '../../shared/inventory';
import { parseRupeesToCents } from '../../shared/money';

const IMPORT_COLUMNS = [
  'name',
  'receipt_name',
  'barcode',
  'category',
  'unit',
  'cost',
  'price',
  'vat',
  'low_stock_level',
  'active',
] as const;

type ImportColumn = (typeof IMPORT_COLUMNS)[number];

interface CsvRecord {
  readonly lineNumber: number;
  readonly fields: readonly string[];
}

interface CsvParseResult {
  readonly records: CsvRecord[];
  readonly error: ProductImportError | null;
}

function parseCsvRecords(csvText: string): CsvParseResult {
  const text = csvText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const records: CsvRecord[] = [];
  let fields: string[] = [];
  let field = '';
  let inQuotes = false;
  let line = 1;
  let recordLine = 1;
  let quoteErrorLine: number | null = null;
  let fieldQuoted = false;

  function endRecord(): void {
    fields.push(field);
    const isBlank = fields.length === 1 && fields[0]?.trim() === '';
    if (!isBlank) {
      records.push({ lineNumber: recordLine, fields });
    }
    fields = [];
    field = '';
    fieldQuoted = false;
  }

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] as string;
    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        if (char === '\n') {
          line += 1;
        }
        field += char;
      }
      continue;
    }

    if (char === '"' && field === '' && !fieldQuoted) {
      inQuotes = true;
      fieldQuoted = true;
    } else if (char === '"') {
      if (quoteErrorLine === null) {
        quoteErrorLine = line;
      }
    } else if (char === ',') {
      fields.push(field);
      field = '';
      fieldQuoted = false;
    } else if (char === '\n') {
      endRecord();
      line += 1;
      recordLine = line;
    } else {
      field += char;
    }
  }

  if (inQuotes) {
    return { records: [], error: { row: recordLine, message: 'The CSV has an unclosed quote.' } };
  }
  if (quoteErrorLine !== null) {
    return {
      records: [],
      error: {
        row: quoteErrorLine,
        message: 'The CSV has a quote inside a value that was not quoted properly.',
      },
    };
  }
  if (field !== '' || fields.length > 0) {
    endRecord();
  }
  return { records, error: null };
}

function parseYesNo(value: string): boolean | null {
  const normalized = value.trim().toLowerCase();
  if (normalized === 'yes' || normalized === 'true' || normalized === '1') {
    return true;
  }
  if (normalized === 'no' || normalized === 'false' || normalized === '0') {
    return false;
  }
  return null;
}

export function parseProductImportCsv(
  csvText: string,
  existingBarcodes: ReadonlySet<string>,
): ProductImportPreview {
  const parsed = parseCsvRecords(csvText);
  if (parsed.error !== null) {
    return { rows: [], errors: [parsed.error], valid: false };
  }
  if (parsed.records.length === 0) {
    return {
      rows: [],
      errors: [{ row: 1, message: 'The CSV is empty.' }],
      valid: false,
    };
  }

  const headerRecord = parsed.records[0] as CsvRecord;
  const header = headerRecord.fields.map((value) => value.trim().toLowerCase());
  const expected = [...IMPORT_COLUMNS];
  const headerValid =
    header.length === expected.length &&
    new Set(header).size === header.length &&
    expected.every((column) => header.includes(column));
  if (!headerValid) {
    return {
      rows: [],
      errors: [
        {
          row: headerRecord.lineNumber,
          message: `The first row must be the header: ${IMPORT_COLUMNS.join(',')}`,
        },
      ],
      valid: false,
    };
  }
  const columnIndex = new Map<ImportColumn, number>();
  for (const column of IMPORT_COLUMNS) {
    columnIndex.set(column, header.indexOf(column));
  }

  const dataRecords = parsed.records.slice(1);
  if (dataRecords.length === 0) {
    return {
      rows: [],
      errors: [{ row: headerRecord.lineNumber, message: 'The CSV has no product rows.' }],
      valid: false,
    };
  }

  const errors: ProductImportError[] = [];
  const rows: ProductImportRow[] = [];
  const barcodeRows = new Map<string, number>();

  for (const record of dataRecords) {
    const rowErrors: string[] = [];
    const rowNumber = record.lineNumber;
    if (record.fields.length !== IMPORT_COLUMNS.length) {
      errors.push({
        row: rowNumber,
        message: `Expected ${IMPORT_COLUMNS.length} columns but found ${record.fields.length}.`,
      });
      continue;
    }
    const value = (column: ImportColumn): string =>
      (record.fields[columnIndex.get(column) as number] ?? '').trim();

    const name = value('name');
    if (name.length === 0) {
      rowErrors.push('Name is required.');
    } else if (name.length > 100) {
      rowErrors.push('Name is too long.');
    }

    let receiptName = value('receipt_name');
    if (receiptName.length === 0) {
      receiptName = shortenReceiptName(name);
    }
    if (receiptName.length === 0) {
      rowErrors.push('Receipt name is required.');
    } else if (receiptName.length > 32) {
      rowErrors.push('Receipt name can be at most 32 characters.');
    }

    const barcode = value('barcode');
    if (barcode !== '') {
      if (!isValidProductBarcode(barcode)) {
        rowErrors.push(
          'Barcode must be 4 to 64 letters, numbers, dots, dashes or underscores and cannot look like a receipt code.',
        );
      } else if (existingBarcodes.has(barcode)) {
        rowErrors.push('Barcode already belongs to another product.');
      } else {
        const earlierRow = barcodeRows.get(barcode);
        if (earlierRow !== undefined) {
          rowErrors.push(`Duplicate barcode (also on row ${earlierRow}).`);
        } else {
          barcodeRows.set(barcode, rowNumber);
        }
      }
    }

    const categoryName = value('category');
    if (categoryName.length === 0) {
      rowErrors.push('Category is required.');
    } else if (categoryName.length > 60) {
      rowErrors.push('Category name is too long.');
    }

    const unit = value('unit');
    if (unit.length === 0) {
      rowErrors.push('Unit is required.');
    } else if (unit.length > 20) {
      rowErrors.push('Unit is too long.');
    }

    const costCents = parseRupeesToCents(value('cost'));
    if (costCents === null) {
      rowErrors.push('Cost must be a non-negative amount with up to 2 decimals.');
    }
    const priceCents = parseRupeesToCents(value('price'));
    if (priceCents === null) {
      rowErrors.push('Price must be a non-negative amount with up to 2 decimals.');
    }

    const vatValue = value('vat').toLowerCase();
    let vatExempt: boolean | null = null;
    if (vatValue === 'taxable') {
      vatExempt = false;
    } else if (vatValue === 'exempt') {
      vatExempt = true;
    } else {
      rowErrors.push('VAT must be taxable or exempt.');
    }

    const lowStockText = value('low_stock_level');
    let lowStockLevelThousandths: number | null = null;
    if (!/^\d{1,9}$/.test(lowStockText)) {
      rowErrors.push('Low-stock level must be a whole number of zero or more.');
    } else {
      lowStockLevelThousandths = Number.parseInt(lowStockText, 10) * 1000;
    }

    const active = parseYesNo(value('active'));
    if (active === null) {
      rowErrors.push('Active must be yes or no.');
    }

    if (
      rowErrors.length > 0 ||
      costCents === null ||
      priceCents === null ||
      vatExempt === null ||
      lowStockLevelThousandths === null ||
      active === null
    ) {
      for (const message of rowErrors) {
        errors.push({ row: rowNumber, message });
      }
      continue;
    }

    rows.push({
      rowNumber,
      name,
      receiptName,
      barcode,
      categoryName,
      unit,
      costCents,
      priceCents,
      vatExempt,
      lowStockLevelThousandths,
      active,
    });
  }

  return { rows, errors, valid: errors.length === 0 && rows.length > 0 };
}
