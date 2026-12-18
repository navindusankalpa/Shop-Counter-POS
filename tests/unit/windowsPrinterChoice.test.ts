import { describe, expect, it } from 'vitest';
import { isVirtualPrinter, parsePrinterList } from '../../src/main/printing/transports';

describe('Windows printers that cannot print receipts', () => {
  it('recognises PDF, XPS, fax and OneNote printers by their port or driver', () => {
    expect(isVirtualPrinter({ portName: 'PORTPROMPT:', driverName: 'Microsoft Print To PDF' })).toBe(true);
    expect(isVirtualPrinter({ portName: 'PORTPROMPT:', driverName: 'Microsoft XPS Document Writer v4' })).toBe(true);
    expect(isVirtualPrinter({ portName: 'SHRFAX:', driverName: 'Microsoft Shared Fax Driver' })).toBe(true);
    expect(isVirtualPrinter({ portName: 'nul:', driverName: 'Send to Microsoft OneNote 16 Driver' })).toBe(true);
    expect(
      isVirtualPrinter({
        portName: 'Microsoft.Office.OneNote_16001_x64__8wekyb3d8bbwe_microsoft.onenoteim_S-1-5-21',
        driverName: 'Microsoft Software Printer Driver',
      }),
    ).toBe(true);
  });

  it('keeps real receipt printers: USB, network and serial ports', () => {
    expect(isVirtualPrinter({ portName: 'USB001', driverName: 'Bixolon SRP-350 Series' })).toBe(false);
    expect(isVirtualPrinter({ portName: '192.168.1.50', driverName: 'Generic / Text Only' })).toBe(false);
    expect(isVirtualPrinter({ portName: 'COM3', driverName: 'Generic / Text Only' })).toBe(false);
  });

  it('parses the list, drops virtual printers, and sorts the rest', () => {
    const output = [
      'Microsoft Print to PDF|PORTPROMPT:|Microsoft Print To PDF',
      'Zebra Kitchen|USB002|ZDesigner Driver',
      'Bixolon Counter|USB001|Bixolon SRP-350 Series',
      'Fax|SHRFAX:|Microsoft Shared Fax Driver',
      '',
    ].join('\r\n');
    expect(parsePrinterList(output)).toEqual(['Bixolon Counter', 'Zebra Kitchen']);
  });

  it('ignores lines that do not have the three fields', () => {
    expect(parsePrinterList('just a name\nBixolon|USB001|Driver')).toEqual(['Bixolon']);
  });
});
