import type { PosApi } from '../shared/api';

declare global {
  interface Window {
    readonly pos: PosApi;
  }
}

export {};
