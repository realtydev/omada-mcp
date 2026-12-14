import { AsyncLocalStorage } from 'node:async_hooks';

/** Only entered by read tools. Authentication and writes do not inherit a transport cancellation signal. */
export const readContext = new AsyncLocalStorage<{ signal: AbortSignal; progress: () => void }>();
