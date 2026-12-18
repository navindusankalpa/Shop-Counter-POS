import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { SerialPort } from 'serialport';
import { AppError } from '../errors';

export interface PrinterConnection {
  readonly connectionType: 'none' | 'windows' | 'network' | 'serial';
  readonly windowsPrinterName: string;
  readonly networkHost: string;
  readonly networkPort: number;
  readonly serialPath: string;
  readonly serialBaudRate: number;
}

export interface SerialPortLike {
  open(callback: (error?: Error | null) => void): void;
  write(data: Buffer, callback: (error?: Error | null) => void): boolean;
  drain(callback: (error?: Error | null) => void): void;
  close(callback?: (error?: Error | null) => void): void;
}

export interface SerialPortOptions {
  readonly path: string;
  readonly baudRate: number;
  readonly autoOpen: false;
}

const WINDOWS_TIMEOUT_MS = 30_000;
const LIST_TIMEOUT_MS = 15_000;
const NETWORK_TIMEOUT_MS = 5_000;

const WINDOWS_RAW_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class ShopCounterRawPrint {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public class DOCINFO {
    [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
    [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
    [MarshalAs(UnmanagedType.LPWStr)] public string pDataType;
  }
  [DllImport("winspool.drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool OpenPrinter(string szPrinter, out IntPtr hPrinter, IntPtr pd);
  [DllImport("winspool.drv", SetLastError = true)]
  public static extern bool ClosePrinter(IntPtr hPrinter);
  [DllImport("winspool.drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool StartDocPrinter(IntPtr hPrinter, int level, [In, MarshalAs(UnmanagedType.LPStruct)] DOCINFO di);
  [DllImport("winspool.drv", SetLastError = true)]
  public static extern bool EndDocPrinter(IntPtr hPrinter);
  [DllImport("winspool.drv", SetLastError = true)]
  public static extern bool StartPagePrinter(IntPtr hPrinter);
  [DllImport("winspool.drv", SetLastError = true)]
  public static extern bool EndPagePrinter(IntPtr hPrinter);
  [DllImport("winspool.drv", SetLastError = true)]
  public static extern bool WritePrinter(IntPtr hPrinter, IntPtr pBytes, int dwCount, out int dwWritten);

  public static void Send(string printerName, byte[] bytes) {
    IntPtr hPrinter;
    if (!OpenPrinter(printerName, out hPrinter, IntPtr.Zero)) throw new Exception("OpenPrinter failed " + Marshal.GetLastWin32Error());
    try {
      DOCINFO di = new DOCINFO();
      di.pDocName = "Shop Counter POS";
      di.pDataType = "RAW";
      if (!StartDocPrinter(hPrinter, 1, di)) throw new Exception("StartDocPrinter failed " + Marshal.GetLastWin32Error());
      try {
        if (!StartPagePrinter(hPrinter)) throw new Exception("StartPagePrinter failed " + Marshal.GetLastWin32Error());
        IntPtr buffer = Marshal.AllocCoTaskMem(bytes.Length);
        try {
          Marshal.Copy(bytes, 0, buffer, bytes.Length);
          int written;
          if (!WritePrinter(hPrinter, buffer, bytes.Length, out written) || written != bytes.Length) throw new Exception("WritePrinter failed " + Marshal.GetLastWin32Error());
        } finally { Marshal.FreeCoTaskMem(buffer); }
        EndPagePrinter(hPrinter);
      } finally { EndDocPrinter(hPrinter); }
    } finally { ClosePrinter(hPrinter); }
  }
}
'@
[ShopCounterRawPrint]::Send($env:SHOP_PRINTER_NAME, [System.IO.File]::ReadAllBytes($env:SHOP_PRINT_FILE))
`;

const WINDOWS_LIST_SCRIPT = `
$ErrorActionPreference = 'Stop'
Get-Printer | ForEach-Object { "$($_.Name)|$($_.PortName)|$($_.DriverName)" }
`;

const WINDOWS_PORT_SCRIPT = `
$ErrorActionPreference = 'Stop'
Get-Printer -Name $env:SHOP_PRINTER_NAME | ForEach-Object { "$($_.PortName)|$($_.DriverName)" }
`;

export interface WindowsPrinterInfo {
  readonly portName: string;
  readonly driverName: string;
}

/**
 * PDF, XPS, fax and OneNote "printers" save the job as a file instead of printing it. Raw receipt
 * bytes sent to them become a broken file (for example a 0 KB PDF in Documents), so they are never used.
 */
export function isVirtualPrinter(printer: WindowsPrinterInfo): boolean {
  const port = printer.portName.trim().toLowerCase();
  const driver = printer.driverName.toLowerCase();
  if (['portprompt:', 'shrfax:', 'nul:', 'xpsport:', 'file:'].includes(port)) {
    return true;
  }
  if (port.includes('onenote')) {
    return true;
  }
  return /\b(pdf|xps|onenote|fax)\b/.test(driver);
}

/** Reads the "name|port|driver" lines from the printer list, leaving out virtual printers. */
export function parsePrinterList(output: string): string[] {
  const names = output
    .split(/\r?\n/)
    .map((line) => line.trim().split('|'))
    .filter((parts) => parts.length === 3)
    .filter(([, portName, driverName]) => !isVirtualPrinter({ portName: portName ?? '', driverName: driverName ?? '' }))
    .map(([name]) => (name ?? '').trim())
    .filter((name) => name.length > 0);
  return [...new Set(names)].sort((a, b) => a.localeCompare(b));
}

function encodedPowerShell(script: string): string[] {
  return [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-EncodedCommand',
    Buffer.from(script, 'utf16le').toString('base64'),
  ];
}

export function buildWindowsRawPrintCommand(input: {
  readonly printerName: string;
  readonly filePath: string;
}): { readonly file: string; readonly args: string[]; readonly env: Record<string, string> } {
  return {
    file: 'powershell.exe',
    args: encodedPowerShell(WINDOWS_RAW_SCRIPT),
    env: { SHOP_PRINTER_NAME: input.printerName, SHOP_PRINT_FILE: input.filePath },
  };
}

function runPowerShell(
  args: readonly string[],
  env: Record<string, string>,
  timeoutMs: number,
): Promise<{ readonly code: number | null; readonly stdout: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', [...args], {
      env: { ...process.env, ...env },
      windowsHide: true,
    });
    let stdout = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', () => {
      // Errors are reported through the exit code. The details stay out of the UI.
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(new AppError('PRINTER_ERROR', 'The Windows printer did not respond in time.'));
    }, timeoutMs);
    child.on('error', () => {
      clearTimeout(timer);
      reject(new AppError('PRINTER_ERROR', 'Windows could not start the printing helper.'));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout });
    });
  });
}

export async function sendWindowsBytes(printerName: string, bytes: Uint8Array): Promise<void> {
  const check = await runPowerShell(encodedPowerShell(WINDOWS_PORT_SCRIPT), { SHOP_PRINTER_NAME: printerName }, LIST_TIMEOUT_MS);
  const [portName = '', driverName = ''] = check.stdout.trim().split('|');
  if (check.code !== 0 || (portName === '' && driverName === '')) {
    throw new AppError('PRINTER_ERROR', `Windows cannot find the printer "${printerName}". Choose it again on the Printer page.`);
  }
  if (isVirtualPrinter({ portName, driverName })) {
    throw new AppError(
      'PRINTER_ERROR',
      `"${printerName}" saves a file instead of printing. Choose your receipt printer on the Printer page.`,
    );
  }
  const filePath = path.join(os.tmpdir(), `shopcounter-print-${crypto.randomUUID()}.bin`);
  fs.writeFileSync(filePath, bytes, { mode: 0o600 });
  try {
    const command = buildWindowsRawPrintCommand({ printerName, filePath });
    const result = await runPowerShell(command.args, command.env, WINDOWS_TIMEOUT_MS);
    if (result.code !== 0) {
      throw new AppError(
        'PRINTER_ERROR',
        `The printer "${printerName}" did not print. Check that it is on, connected and has paper.`,
      );
    }
  } finally {
    fs.rmSync(filePath, { force: true });
  }
}

export async function listWindowsPrinters(): Promise<string[]> {
  const result = await runPowerShell(encodedPowerShell(WINDOWS_LIST_SCRIPT), {}, LIST_TIMEOUT_MS);
  if (result.code !== 0) {
    throw new AppError('PRINTER_ERROR', 'Windows could not list the installed printers.');
  }
  return parsePrinterList(result.stdout);
}

export interface NetworkSendOptions {
  readonly host: string;
  readonly port: number;
  readonly bytes: Uint8Array;
  readonly timeoutMs?: number;
  readonly connect?: (host: string, port: number) => net.Socket;
}

/**
 * Sends the bytes over TCP (usually port 9100). Success means the data has been
 * handed to the network. It does not wait for the printer to close the connection,
 * because many printers never do, and a false failure would invite a repeat print.
 */
export function sendNetworkBytes(options: NetworkSendOptions): Promise<void> {
  const timeoutMs = options.timeoutMs ?? NETWORK_TIMEOUT_MS;
  const where = `${options.host}:${options.port}`;
  return new Promise((resolve, reject) => {
    const socket = options.connect
      ? options.connect(options.host, options.port)
      : net.createConnection({ host: options.host, port: options.port });
    let settled = false;
    const settle = (error?: AppError): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (error) {
        socket.destroy();
        reject(error);
      } else {
        resolve();
      }
    };
    socket.setTimeout(timeoutMs, () => {
      settle(new AppError('PRINTER_ERROR', `The printer at ${where} did not respond in time.`));
    });
    socket.once('error', () => {
      settle(
        new AppError(
          'PRINTER_ERROR',
          `Cannot reach the printer at ${where}. Check the cable, power and IP address.`,
        ),
      );
    });
    socket.once('connect', () => {
      socket.end(Buffer.from(options.bytes), () => {
        settle();
      });
    });
  });
}

export interface SerialSendOptions {
  readonly path: string;
  readonly baudRate: number;
  readonly bytes: Uint8Array;
  readonly createPort?: (options: SerialPortOptions) => SerialPortLike;
}

function callbackPromise(action: (done: (error?: Error | null) => void) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    action((error) => {
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    });
  });
}

export async function sendSerialBytes(options: SerialSendOptions): Promise<void> {
  const create =
    options.createPort ?? ((portOptions: SerialPortOptions): SerialPortLike => new SerialPort(portOptions));
  const port = create({ path: options.path, baudRate: options.baudRate, autoOpen: false });
  try {
    await callbackPromise((done) => port.open(done));
    await callbackPromise((done) => {
      port.write(Buffer.from(options.bytes), done);
    });
    await callbackPromise((done) => port.drain(done));
  } catch {
    throw new AppError(
      'PRINTER_ERROR',
      `Cannot print on the serial port ${options.path}. Check the cable and the port in printer settings.`,
    );
  } finally {
    await new Promise<void>((resolve) => {
      port.close(() => resolve());
    });
  }
}

export async function sendToPrinter(
  connection: PrinterConnection,
  bytes: Uint8Array,
  serialCreatePort?: (options: SerialPortOptions) => SerialPortLike,
): Promise<void> {
  switch (connection.connectionType) {
    case 'none':
      throw new AppError('PRINTER_ERROR', 'No printer is set up. Set one up in Shop settings.');
    case 'windows':
      await sendWindowsBytes(connection.windowsPrinterName, bytes);
      return;
    case 'network':
      await sendNetworkBytes({
        host: connection.networkHost,
        port: connection.networkPort,
        bytes,
      });
      return;
    case 'serial':
      await sendSerialBytes({
        path: connection.serialPath,
        baudRate: connection.serialBaudRate,
        bytes,
        ...(serialCreatePort !== undefined ? { createPort: serialCreatePort } : {}),
      });
      return;
  }
}
