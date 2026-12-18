import type { IpcMain } from 'electron';
import { createIpcHandlers, type IpcDependencies } from './router';

export function registerIpcHandlers(ipcMain: IpcMain, deps: IpcDependencies): void {
  const handlers = createIpcHandlers(deps);
  for (const [channel, handler] of handlers) {
    ipcMain.handle(channel, (_event, rawInput: unknown) => handler(rawInput));
  }
}
