import { isIP } from 'node:net';
import type { ResourceRead, ResourceRow } from './resourceInventory.js';

const SITE = '/openapi/v1/{omadacId}/sites/{siteId}';
export const DDNS_PATH = `${SITE}/setting/service/ddns`;
export const DDNS_UPDATE_URL_PATH = '/openapi/v1/{omadacId}/sitetemplates/{siteTemplateId}/setting/service/ddns/update-url';
export const ONE_TO_ONE_NAT_PATH = `${SITE}/nat/one-to-one-nat`;
const INTERNET_PATH = `${SITE}/internet`;

function object(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function validateDdnsInput(body: Record<string, unknown>): void {
    if (typeof body.password !== 'string' || !body.password.trim() || /^\*+$|^\[redacted\]$/i.test(body.password.trim())) {
        throw new Error('Supply an explicit, unmasked DDNS password.');
    }
    const { updateUrl } = body;
    if (
        body.service === 4 &&
        updateUrl !== undefined &&
        (typeof updateUrl !== 'string' || !['[USERNAME]', '[PASSWORD]', '[DOMAIN]'].every((key) => updateUrl.includes(key)))
    ) {
        throw new Error('A custom DDNS update URL must include [USERNAME], [PASSWORD], and [DOMAIN] placeholders.');
    }
}

/** The DDNS grid exposes interval settings as top-level fields. Password read-back is never used. */
export function ddnsConfig(row: Record<string, unknown>, fields: string[]): Record<string, unknown> {
    const config = Object.fromEntries(fields.filter((key) => key !== 'password' && row[key] !== undefined).map((key) => [key, row[key]]));
    if (!config.domainName || (row.service !== 0 && row.service !== 1 && row.service !== 4)) delete config.domainName;
    if (row.service !== 4 || !config.updateUrl) delete config.updateUrl;
    if (fields.includes('interval') && config.interval === undefined && row.service !== 5) {
        if (typeof row.customInterval === 'number' && row.customInterval > 0 && (row.service === 0 || row.service === 1 || row.service === 4)) {
            config.interval = { customInterval: row.customInterval };
        } else if (typeof row.updateInterval === 'number') config.interval = { updateInterval: row.updateInterval };
    }
    return config;
}

export function ddnsIdentity(row: Record<string, unknown>): string | undefined {
    if (typeof row.service !== 'number' || typeof row.interfacePortId !== 'string' || !row.interfacePortId) return undefined;
    const host =
        [0, 1, 4].includes(row.service) && typeof row.domainName === 'string' && row.domainName.trim()
            ? row.domainName.trim().toLowerCase()
            : undefined;
    const key = host ?? (typeof row.username === 'string' && row.username ? row.username : undefined);
    return key === undefined ? undefined : JSON.stringify([row.service, row.interfacePortId, key]);
}

export function validateDdnsReferences(body: Record<string, unknown>, rows: ResourceRow[], id: string | undefined): void {
    if (body.service !== 4) return;
    if (body.updateUrl === undefined) throw new Error('A custom DDNS entry requires an update URL template.');
    if (rows.some((row) => row.id !== id && row.service === 4 && row.updateUrl !== body.updateUrl)) {
        throw new Error('The custom DDNS update URL is shared. This change could affect another custom entry.');
    }
}

export function validateNatInput(body: Record<string, unknown>): void {
    if (['externalIp', 'internalIp'].some((key) => typeof body[key] !== 'string' || isIP(body[key] as string) !== 4)) {
        throw new Error('One-to-one NAT requires valid external and internal IPv4 addresses.');
    }
    const interfaces = body.interfaceIds;
    if (
        !Array.isArray(interfaces) ||
        !interfaces.length ||
        interfaces.length > 1000 ||
        interfaces.some((id) => typeof id !== 'string' || !id.trim()) ||
        new Set(interfaces).size !== interfaces.length
    ) {
        throw new Error('One-to-one NAT requires a nonempty list of unique WAN port IDs.');
    }
}

export function comparableNat(row: Record<string, unknown>): Record<string, unknown> {
    return Array.isArray(row.interfaceIds) ? { ...row, interfaceIds: [...row.interfaceIds].sort() } : row;
}

export async function validateNatWans(body: Record<string, unknown>, read: ResourceRead, params: Record<string, unknown>): Promise<void> {
    const result = await read(INTERNET_PATH, params);
    if (!object(result) || result.siteId !== params.siteId || !Array.isArray(result.wanPortSettings) || result.wanPortSettings.length > 1000) {
        throw new Error('One-to-one NAT requires WAN settings from the selected site.');
    }
    const ports = new Map<string, unknown>();
    for (const port of result.wanPortSettings) {
        if (!object(port) || typeof port.portId !== 'string' || !port.portId || ports.has(port.portId))
            throw new Error('WAN port identity is missing or ambiguous.');
        ports.set(port.portId, object(port.wanPortIpv4Setting) ? port.wanPortIpv4Setting.protoType : undefined);
    }
    if ((body.interfaceIds as string[]).some((id) => ports.get(id) !== 0)) {
        throw new Error('One-to-one NAT requires every selected WAN port to report static IPv4 configuration.');
    }
}
