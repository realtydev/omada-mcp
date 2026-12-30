import { evidenceMac } from './healthDiagnostics.js';

interface Identity {
    name?: string;
    mac: string;
    ip?: string;
    hostName?: string;
}

export function findIdentity<T extends Identity>(rows: T[], value: string, id: (row: T) => string | undefined): T | undefined {
    const query = value.trim().toLowerCase();
    if (!query) return undefined;
    const mac = evidenceMac(query);
    const exact = rows.filter((row) => id(row) === value || (mac && evidenceMac(row.mac) === mac));
    const matches = exact.length
        ? exact
        : rows.filter((row) => [row.name, row.hostName, row.ip].some((v) => typeof v === 'string' && v.trim().toLowerCase() === query));
    if (matches.length > 1) throw new Error('Multiple matches on this site. Use a unique MAC address or ID.');
    return matches[0];
}
