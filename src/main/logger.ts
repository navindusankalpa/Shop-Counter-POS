import fs from 'node:fs';
import path from 'node:path';
import { resolveDataDir } from './db/paths';

const MAX_LOG_BYTES = 1_000_000;
const KEEP_FILES = 3;

function logsDir(): string {
  return path.join(resolveDataDir(process.env), '..', 'logs');
}

function rotateIfNeeded(logFile: string): void {
  try {
    if (!fs.existsSync(logFile)) {
      return;
    }
    if (fs.statSync(logFile).size <= MAX_LOG_BYTES) {
      return;
    }
    for (let index = KEEP_FILES; index >= 1; index -= 1) {
      const target = `${logFile}.${index}`;
      const source = index === 1 ? logFile : `${logFile}.${index - 1}`;
      if (!fs.existsSync(source)) {
        continue;
      }
      if (fs.existsSync(target)) {
        fs.rmSync(target, { force: true });
      }
      fs.renameSync(source, target);
    }
  } catch {
    // Logging must never stop the app.
  }
}

function write(level: 'INFO' | 'ERROR', message: string): void {
  try {
    const dir = logsDir();
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const logFile = path.join(dir, 'main.log');
    rotateIfNeeded(logFile);
    fs.appendFileSync(logFile, `${new Date().toISOString()} [${level}] ${message}\n`, 'utf8');
  } catch {
    // Logging must never stop the app.
  }
}

export function logInfo(message: string): void {
  write('INFO', message);
}

export function logError(context: string, error: unknown): void {
  const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
  write('ERROR', `${context}: ${detail}`);
}
