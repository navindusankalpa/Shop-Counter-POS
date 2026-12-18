import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { SerialPortMock, type SerialPortMockOpenOptions } from 'serialport';
import { AppError } from '../../src/main/errors';
import {
  buildWindowsRawPrintCommand,
  sendNetworkBytes,
  sendSerialBytes,
  sendToPrinter,
  type PrinterConnection,
} from '../../src/main/printing/transports';

const servers: net.Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    ),
  );
});

function listen(handler: (socket: net.Socket) => void): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer(handler);
    servers.push(server);
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('No port'));
        return;
      }
      resolve(address.port);
    });
  });
}

function connection(overrides: Partial<PrinterConnection> = {}): PrinterConnection {
  return {
    connectionType: 'none',
    windowsPrinterName: '',
    networkHost: '',
    networkPort: 9100,
    serialPath: '',
    serialBaudRate: 9600,
    ...overrides,
  };
}

describe('network printer (TCP, port 9100 by default)', () => {
  it('delivers the exact bytes to the printer socket', async () => {
    const received: Buffer[] = [];
    let finishReading: () => void = () => undefined;
    const readDone = new Promise<void>((resolve) => {
      finishReading = resolve;
    });
    const port = await listen((socket) => {
      socket.on('data', (chunk: Buffer) => received.push(chunk));
      socket.on('end', () => {
        socket.end();
        finishReading();
      });
    });
    const bytes = Uint8Array.from([0x1b, 0x40, 0x41, 0x42, 0x1d, 0x56, 0x42, 0x00]);
    await sendNetworkBytes({ host: '127.0.0.1', port, bytes, timeoutMs: 2000 });
    await readDone;
    expect(Array.from(Buffer.concat(received))).toEqual(Array.from(bytes));
  });

  it('reports an unreachable printer as PRINTER_ERROR', async () => {
    const closedPort = await listen((socket) => socket.end());
    const listener = servers.pop();
    await new Promise<void>((resolve) => {
      listener?.close(() => resolve());
    });
    const error = await sendNetworkBytes({
      host: '127.0.0.1',
      port: closedPort,
      bytes: Uint8Array.from([0x41]),
      timeoutMs: 2000,
    }).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('PRINTER_ERROR');
    expect((error as AppError).message).toMatch(/Cannot reach the printer/);
  });

  it('gives up on a printer that never answers', async () => {
    const error = await sendNetworkBytes({
      host: '192.0.2.10',
      port: 9100,
      bytes: Uint8Array.from([0x41]),
      timeoutMs: 300,
      connect: () => new net.Socket(),
    }).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).message).toMatch(/did not respond/);
  });
});

describe('serial printer', () => {
  it('writes the bytes to the port and resolves after they are drained', async () => {
    SerialPortMock.binding.createPort('COM_TEST_PRINT', { echo: true });
    const echoed: Buffer[] = [];
    const bytes = Uint8Array.from([0x1b, 0x70, 0, 25, 250]);
    await sendSerialBytes({
      path: 'COM_TEST_PRINT',
      baudRate: 9600,
      bytes,
      createPort: (options: SerialPortMockOpenOptions) => {
        const port = new SerialPortMock(options);
        port.on('data', (chunk: Buffer) => echoed.push(chunk));
        return port;
      },
    });
    expect(Array.from(Buffer.concat(echoed))).toEqual(Array.from(bytes));
  });

  it('reports a port that cannot be opened as PRINTER_ERROR', async () => {
    const error = await sendSerialBytes({
      path: 'COM_DOES_NOT_EXIST',
      baudRate: 9600,
      bytes: Uint8Array.from([0x41]),
      createPort: (options: SerialPortMockOpenOptions) => new SerialPortMock(options),
    }).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('PRINTER_ERROR');
  });
});

describe('Windows printer through the spooler', () => {
  it('builds a PowerShell command that sends raw bytes and passes the name through the environment', () => {
    const command = buildWindowsRawPrintCommand({
      printerName: 'BIXOLON "SRP-350" "quoted"; Remove-Item',
      filePath: 'C:\\temp\\receipt.bin',
    });
    expect(command.file).toBe('powershell.exe');
    expect(command.args).toEqual(
      expect.arrayContaining(['-NoProfile', '-NonInteractive', '-EncodedCommand']),
    );
    expect(command.env.SHOP_PRINTER_NAME).toBe('BIXOLON "SRP-350" "quoted"; Remove-Item');
    expect(command.env.SHOP_PRINT_FILE).toBe('C:\\temp\\receipt.bin');

    const encoded = command.args[command.args.indexOf('-EncodedCommand') + 1] ?? '';
    const script = Buffer.from(encoded, 'base64').toString('utf16le');
    expect(script).toContain('OpenPrinter');
    expect(script).toContain('StartDocPrinter');
    expect(script).toContain('WritePrinter');
    expect(script).toContain('RAW');
    expect(script).not.toContain('BIXOLON');
  });
});

describe('dispatch', () => {
  it('refuses to print when no printer is set up', async () => {
    const error = await sendToPrinter(connection(), Uint8Array.from([0x41])).catch(
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('PRINTER_ERROR');
    expect((error as AppError).message).toMatch(/No printer is set up/);
  });
});
