import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { EnvironmentConfig } from '../config.js';
import type { OmadaClient } from '../omadaClient/index.js';
import { mspCustomerScopeOf } from '../omadaClient/mspCustomers.js';
import { networkChangeReceiptSchema, radioChangeConfig, radioConfigSchema } from '../omadaClient/networkChange.js';
import { type ToolCategory, toolDefinition } from '../tools/definitions.js';
import { toToolResult } from './common.js';
import type { ToolCatalog } from './toolCatalog.js';
import type { ToolAccessPolicy } from './toolPolicy.js';

export type HistoryOptions = Partial<Pick<EnvironmentConfig, 'baseUrl' | 'omadacId' | 'siteId' | 'historyDirectory' | 'mspId'>> & {
    controllerAlias?: string;
};
const receiptTools = new Set([
    'executeApiOperation',
    'rollbackNetworkChange',
    'updateSsid',
    'setApRadio',
    'updateRateLimitProfile',
    'createDhcpReservation',
    'updateDhcpReservation',
    'deleteDhcpReservation',
]);
const id = z.string().regex(/^\d{13}-[a-f0-9-]{36}$/);
const identity = z.string().min(1).max(256);
const ssid = z.object({
    id: identity.optional(),
    ssidId: identity.optional(),
    name: z.string().max(128).optional(),
    band: z.number().optional(),
    broadcast: z.boolean().optional(),
    ssidEnable: z.boolean().optional(),
    security: z.number().optional(),
    vlanEnable: z.boolean().optional(),
    vlanId: z.number().optional(),
    guestNetEnable: z.boolean().optional(),
    enable11r: z.boolean().optional(),
    pmfMode: z.number().optional(),
});
const snapshot = z.strictObject({
    wlanId: identity,
    ssids: z.array(ssid).max(128),
    apMac: identity.optional(),
    radios: radioConfigSchema.optional(),
});
const schema = z.strictObject({
    id,
    at: z.string().datetime(),
    siteId: identity.optional(),
    tool: z.string().regex(/^[a-zA-Z][a-zA-Z0-9]*$/),
    status: z.enum(['verified', 'unverified', 'snapshot']),
    receipt: networkChangeReceiptSchema.optional(),
    snapshot: snapshot.optional(),
});
type Entry = z.infer<typeof schema>;
type Row = Record<string, unknown>;
const object = (v: unknown): Row => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Row) : {});
function comparableSnapshot(value: z.infer<typeof snapshot>) {
    const rows = value.ssids.map((s, i) => [s.id ?? s.ssidId ?? s.name ?? String(i), s] as const);
    if (new Set(rows.map(([key]) => key)).size !== rows.length) return value;
    return { ...value, ssids: Object.fromEntries(rows) };
}
function diff(before: unknown, after: unknown, path = ''): string[] {
    if (isDeepStrictEqual(before, after)) return [];
    const a = object(before),
        b = object(after);
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
    if (keys.length)
        return keys.flatMap((k) => diff(Object.hasOwn(a, k) ? a[k] : undefined, Object.hasOwn(b, k) ? b[k] : undefined, path ? path + '.' + k : k));
    return [
        path + ' · ' + (before === undefined ? 'absent' : JSON.stringify(before)) + ' → ' + (after === undefined ? 'absent' : JSON.stringify(after)),
    ];
}
function visible(e: Entry, policy: ToolAccessPolicy, controllerId: string) {
    if (e.receipt && e.receipt.controllerId !== controllerId) return false;
    const resource = e.receipt?.resource;
    const category = resource
        ? resource === 'rate-limit-profile'
            ? 'clients'
            : resource === 'ssid-basic' || resource === 'ap-radio'
              ? 'wireless'
              : 'network'
        : e.snapshot
          ? 'wireless'
          : toolDefinition(e.tool)?.domain;
    return category && category !== 'discovery' ? policy.allowsCategory(category as ToolCategory, false) : policy.unrestricted;
}
async function privateDir(path: string) {
    await mkdir(path, { recursive: true, mode: 0o700 });
    const stat = await lstat(path);
    if (!stat.isDirectory() || stat.mode & 0o077 || (process.getuid && stat.uid !== process.getuid()))
        throw new Error('History requires an owner-only directory (0700).');
}
// Atomic, independent records avoid rewriting a shared index or replaying a controller write.
async function journal(root: string, key: string) {
    await privateDir(root);
    const dir = join(root, createHash('sha256').update(key).digest('hex'));
    await privateDir(dir);
    const list = async () =>
        (await readdir(dir))
            .filter((name) => id.safeParse(name).success)
            .sort()
            .reverse();
    const get = async (name: string) => {
        const file = await open(join(dir, id.parse(name)), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
            const stat = await file.stat();
            if (!stat.isFile() || stat.size > 262144 || stat.mode & 0o077) throw new Error('Invalid private record.');
            const entry = schema.parse(JSON.parse(await file.readFile('utf8')));
            if (entry.id !== name) throw new Error('History identifier mismatch.');
            return entry;
        } finally {
            await file.close();
        }
    };
    const save = async (value: Omit<Entry, 'id' | 'at'>) => {
        const now = new Date();
        const entry = schema.parse({ ...value, at: now.toISOString(), id: now.getTime() + '-' + randomUUID() });
        const body = JSON.stringify(entry);
        if (Buffer.byteLength(body) > 262144) throw new Error('Record exceeds local history limit.');
        const dest = join(dir, entry.id);
        await writeFile(dest + '.tmp', body, { mode: 0o600, flag: 'wx' });
        await rename(dest + '.tmp', dest);
        for (const stale of (await list()).slice(250)) await unlink(join(dir, stale)).catch(() => undefined);
        return entry;
    };
    return { get, list, save };
}

export function enableHistory(catalog: ToolCatalog, client: OmadaClient, policy: ToolAccessPolicy, options: HistoryOptions) {
    const { historyDirectory: root, baseUrl, omadacId } = options;
    if (!root) return;
    if (!baseUrl || !omadacId) throw new Error('Missing controller identity for history.');
    const scope = mspCustomerScopeOf(client);
    const customer =
        scope && !scope.defaultCustomerId ? z.object({ customerId: identity }) : scope ? z.object({ customerId: identity.optional() }) : z.object({});
    const store = async (args: Row) => {
        const controllerId = scope ? await scope.resolveCustomerId?.(args.customerId as string | undefined) : omadacId;
        if (!controllerId) throw new Error('Missing history customer.');
        const db = await journal(root, JSON.stringify([options.controllerAlias, baseUrl, options.mspId, controllerId]));
        const find = async (name: string) => {
            const entry = await db.get(name).catch(() => undefined);
            if (!entry || !visible(entry, policy, controllerId)) throw new Error('Record unavailable for this scope.');
            return entry;
        };
        return { ...db, find, controllerId };
    };
    for (const [name, tool] of catalog) {
        if (!tool.annotations?.destructiveHint) continue;
        const run = tool.handler;
        tool.handler = async (args, extra) => {
            const result = await run(args, extra);
            if (result.isError || args.dryRun !== false || (name === 'genericApiCall' && args.method === 'GET')) return result;
            try {
                const block = result.content[0];
                let value: Row = {};
                if (block?.type === 'text') {
                    try {
                        value = object(JSON.parse(block.text));
                    } catch {
                        /* plain acknowledgements */
                    }
                }
                if (value.dryRun === true || value.written === false || value.method === 'GET') return result;
                const verified =
                    value.verified === true ||
                    object(value.verification).status === 'verified' ||
                    (name === 'setApRadio' && object(value.verification).ok === true);
                const receipt = verified && receiptTools.has(name) ? networkChangeReceiptSchema.safeParse(value.rollbackReceipt).data : undefined;
                const db = await store(args);
                if (receipt && receipt.controllerId !== db.controllerId) throw new Error('Unmatched controller');
                const entry = await db.save({
                    tool: name,
                    status: verified ? 'verified' : 'unverified',
                    siteId: receipt?.siteId ?? identity.safeParse(args.siteId ?? object(args.params).siteId ?? options.siteId).data,
                    receipt,
                });
                return { ...result, _meta: { ...result._meta, historyId: entry.id } };
            } catch {
                return {
                    ...result,
                    content: [
                        ...result.content,
                        { type: 'text', text: 'Local history unavailable. Check the original result before retrying any change.' },
                    ],
                };
            }
        };
    }
    const read = { readOnlyHint: true, destructiveHint: false };
    catalog.set('listChangeHistory', {
        annotations: read,
        description: 'Newest local changes and snapshots. Filter by site, tool or date. Only verified receipts are eligible for rollback.',
        inputSchema: customer
            .extend({
                siteId: identity.optional(),
                tool: identity.optional(),
                since: z.string().datetime().optional(),
                limit: z.number().int().min(1).max(100).default(20),
                offset: z.number().int().nonnegative().default(0),
            })
            .strict(),
        handler: async (args) => {
            const db = await store(args);
            const entries = [];
            let unreadable = 0;
            for (const name of await db.list()) {
                const e = await db.get(name).catch(() => undefined);
                if (!e) {
                    unreadable++;
                    continue;
                }
                if (
                    !visible(e, policy, db.controllerId) ||
                    (args.siteId && args.siteId !== e.siteId) ||
                    (args.tool && args.tool !== e.tool) ||
                    (args.since && Date.parse(e.at) < Date.parse(String(args.since)))
                )
                    continue;
                let reversible = false;
                if (e.receipt && catalog.has('rollbackNetworkChange')) {
                    try {
                        policy.assertTool('rollbackNetworkChange', e.receipt, true);
                        reversible = true;
                    } catch {
                        /* scoped out */
                    }
                }
                entries.push({ id: e.id, at: e.at, siteId: e.siteId, tool: e.tool, status: e.status, resource: e.receipt?.resource, reversible });
            }
            const end = Number(args.offset) + Number(args.limit);
            return toToolResult({
                entries: entries.slice(Number(args.offset), end),
                total: entries.length,
                unreadable,
                nextOffset: end < entries.length ? end : undefined,
            });
        },
    });
    catalog.set('getChangeHistory', {
        annotations: read,
        description: 'Show a change and readable before/after differences. For snapshots supply an older compareTo ID for the same WLAN and AP.',
        inputSchema: customer.extend({ id, compareTo: id.optional() }).strict(),
        handler: async (args) => {
            const db = await store(args);
            const entry = await db.find(String(args.id));
            const { receipt, snapshot: current, ...meta } = entry;
            const previous = args.compareTo ? await db.find(String(args.compareTo)) : undefined;
            if (
                previous &&
                (!current ||
                    !previous.snapshot ||
                    previous.siteId !== entry.siteId ||
                    previous.snapshot.wlanId !== current.wlanId ||
                    previous.snapshot.apMac !== current.apMac ||
                    previous.at > entry.at)
            )
                throw new Error('Select an earlier snapshot of the same site, WLAN and AP.');
            const before = previous?.snapshot ?? receipt?.before,
                after = current ?? receipt?.applied;
            return toToolResult({
                ...meta,
                resource: receipt?.resource,
                before,
                after,
                differences:
                    previous?.snapshot && current
                        ? diff(comparableSnapshot(previous.snapshot), comparableSnapshot(current))
                        : before !== undefined
                          ? diff(before, after)
                          : undefined,
                comparedAt: previous?.at,
            });
        },
    });
    if (catalog.has('getSsidList'))
        catalog.set('captureConfiguration', {
            annotations: { readOnlyHint: false, destructiveHint: false },
            description:
                'Save a private local snapshot of WLAN settings and optional AP radio settings. Excludes keys and passwords. No controller changes.',
            inputSchema: customer
                .extend({
                    siteId: identity,
                    wlanId: identity,
                    apMac: z
                        .string()
                        .regex(/^(?:[\da-f]{12}|(?:[\da-f]{2}[:-]){5}[\da-f]{2})$/i)
                        .optional(),
                })
                .strict(),
            handler: async (args) => {
                const db = await store(args);
                const siteId = String(args.siteId),
                    wlanId = String(args.wlanId),
                    apMac = args.apMac as string | undefined;
                const capture = async () => {
                    const ssids = z
                        .array(ssid)
                        .max(128)
                        .parse(await client.getSsidList(wlanId, siteId))
                        .sort((a, b) => String(a.id ?? a.ssidId ?? a.name).localeCompare(String(b.id ?? b.ssidId ?? b.name)));
                    const radios = apMac ? radioChangeConfig((await client.getApRadios(apMac, siteId)).radioConfig) : undefined;
                    if (apMac && !radios) throw new Error('Incomplete radio configuration.');
                    const entry = await db.save({
                        tool: 'captureConfiguration',
                        siteId,
                        status: 'snapshot',
                        snapshot: { wlanId, apMac, ssids, radios },
                    });
                    return toToolResult({ id: entry.id, at: entry.at, siteId, wlanId, ssids: ssids.length, apMac });
                };
                return scope ? scope.run(db.controllerId, capture, false) : capture();
            },
        });
    const rollback = catalog.get('rollbackNetworkChange');
    if (rollback)
        catalog.set('rollbackHistoryChange', {
            description: 'Check drift and preview a saved verified change. After explicit confirmation pass dryRun:false to restore once and verify.',
            annotations: rollback.annotations,
            inputSchema: customer.extend({ id, dryRun: z.boolean().default(true) }).strict(),
            handler: async (args, extra) => {
                const db = await store(args);
                const { receipt } = await db.find(String(args.id));
                if (!receipt) throw new Error('No verified rollback receipt for this change.');
                return rollback.handler({ receipt, dryRun: args.dryRun, ...(scope ? { customerId: db.controllerId } : {}) }, extra);
            },
        });
}
