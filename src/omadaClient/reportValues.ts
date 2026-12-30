export type Row = Record<string, unknown>;
export const record = (value: unknown): Row => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : {});
export const array = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
