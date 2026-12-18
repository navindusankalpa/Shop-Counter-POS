import { describe, expect, it } from 'vitest';
import {
  addDays,
  colomboDate,
  colomboHour,
  csvCell,
  isRealDate,
  monthRange,
  previousMonth,
  rupees,
  toCsv,
  utcRangeOf,
  weekRange,
} from '../../src/shared/reports';

describe('Sri Lanka calendar ranges', () => {
  it('starts a day at Colombo midnight, so a 11:59 PM sale stays on its own day', () => {
    // 23:59 on 14 Dec in Colombo is 18:29 UTC on 14 Dec.
    expect(colomboDate('2026-12-14T18:29:00.000Z')).toBe('2026-12-14');
    // 00:00 on 15 Dec in Colombo is 18:30 UTC on 14 Dec.
    expect(colomboDate('2026-12-14T18:30:00.000Z')).toBe('2026-12-15');
    expect(colomboHour('2026-12-14T18:29:00.000Z')).toBe(23);
    expect(colomboHour('2026-12-14T18:30:00.000Z')).toBe(0);

    expect(utcRangeOf({ from: '2026-12-14', to: '2026-12-14' })).toEqual({
      startIso: '2026-12-13T18:30:00.000Z',
      endIso: '2026-12-14T18:30:00.000Z',
    });
  });

  it('makes weeks run Monday to Sunday', () => {
    // 16 Dec 2026 is a Wednesday.
    expect(weekRange('2026-12-16')).toEqual({ from: '2026-12-14', to: '2026-12-20' });
    // Sunday belongs to the week that started on the Monday before it.
    expect(weekRange('2026-12-20')).toEqual({ from: '2026-12-14', to: '2026-12-20' });
    expect(weekRange('2026-12-14')).toEqual({ from: '2026-12-14', to: '2026-12-20' });
  });

  it('covers whole calendar months, including leap years and year ends', () => {
    expect(monthRange('2026-12')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(monthRange('2028-02')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    expect(monthRange('2026-02')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(previousMonth('2027-01')).toBe('2026-12');
    expect(previousMonth('2026-03')).toBe('2026-02');
  });

  it('adds days across month and year boundaries and rejects impossible dates', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(isRealDate('2026-02-29')).toBe(false);
    expect(isRealDate('2028-02-29')).toBe(true);
    expect(isRealDate('2026-13-01')).toBe(false);
  });
});

describe('CSV for spreadsheets and Power BI', () => {
  it('neutralises cells that a spreadsheet would run as formulas', () => {
    expect(csvCell('=HYPERLINK("http://x")')).toBe(`"'=HYPERLINK(""http://x"")"`);
    expect(csvCell('+44 cash')).toBe("'+44 cash");
    expect(csvCell('-1 unit')).toBe("'-1 unit");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('Rice 5kg')).toBe('Rice 5kg');
  });

  it('keeps numbers as numbers, so negative amounts are not mistaken for formulas', () => {
    expect(csvCell(-1000)).toBe('-1000');
    expect(csvCell(1250.5)).toBe('1250.5');
    expect(rupees(-100)).toBe(-1);
    expect(rupees(125_000)).toBe(1250);
  });

  it('quotes commas, quotes and line breaks, and writes a byte-order mark', () => {
    expect(csvCell('Rice, 5kg "premium"')).toBe('"Rice, 5kg ""premium"""');
    expect(csvCell('two\nlines')).toBe('"two\nlines"');
    const csv = toCsv(['name', 'total'], [['Tea', 540], ['Rice', -1]]);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv.slice(1)).toBe('name,total\r\nTea,540\r\nRice,-1\r\n');
  });

  it('refuses rows that do not match the headers', () => {
    expect(() => toCsv(['a', 'b'], [['only one']])).toThrow(RangeError);
  });
});
