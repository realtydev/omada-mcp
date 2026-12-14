import { z } from 'zod';
import type { EnvironmentConfig } from '../config.js';
import type { OmadaClient } from '../omadaClient/index.js';
import { structuredResult, toToolResult } from './common.js';
import type { HistoryOptions } from './history.js';
import { trackRead } from './readOptions.js';
import type { ToolCatalog } from './toolCatalog.js';

export type MemberOptions = Pick<EnvironmentConfig, 'toolProfile' | 'toolCategories' | 'responseMaxBytes'> &
    HistoryOptions & { availableTools?: ReadonlySet<string> };
export interface Member {
    name: string;
    client: OmadaClient;
    options: MemberOptions;
}
type Registered = Member & { catalog: ToolCatalog };
const read = { readOnlyHint: true, destructiveHint: false };
function newer(current: unknown, latest: unknown) {
    if (typeof current !== 'string' || typeof latest !== 'string') return undefined;
    if (current.trim() && current === latest) return false;
    const version = /^v?(\d+)\.(\d+)\.(\d+)(?:\s+Build\s+(\d+).*)?$/i;
    const a = current.match(version),
        b = latest.match(version);
    if (!a || !b) return undefined;
    for (let i = 1; i <= 4; i++) {
        if (!a[i] || !b[i]) return undefined;
        if (Number(a[i]) !== Number(b[i])) return Number(b[i]) > Number(a[i]);
    }
    return undefined;
}
async function compare({ name, client, options, catalog }: Registered, siteId = options.siteId) {
    if (!catalog.has('listDevices')) return { controller: name, status: 'restricted' };
    if (!siteId) return { controller: name, status: 'site required' };
    try {
        const devices = await client.listDevices(siteId, { maxRecords: 1000 });
        const disconnected = devices.filter((d) => String(d.status) === '0').length;
        const unknown = devices.filter((d) => !['0', '1'].includes(String(d.status))).length;
        const gaps: string[] = [];
        if (unknown || devices.length >= 1000) gaps.push('device coverage');
        const gateways = devices.filter((d) => d.type === 'gateway');
        const wan = [];
        if (!catalog.has('getGatewayWanStatus') || !gateways.length) gaps.push('WAN');
        else {
            if (gateways.length > 4) gaps.push('gateway limit');
            for (const gateway of gateways.slice(0, 4)) {
                const status = await client.getGatewayWanStatus(gateway.mac, siteId).catch(() => undefined);
                if (!status?.length) {
                    gaps.push('WAN unavailable');
                    continue;
                }
                for (const { port, latency, loss } of status.slice(0, 16)) {
                    const latencyMs = typeof latency === 'number' && latency >= 0 ? latency : null;
                    const lossPercent = typeof loss === 'number' && loss >= 0 && loss <= 100 ? loss : null;
                    if (latencyMs === null || lossPercent === null) gaps.push('WAN measurements');
                    wan.push({ gateway: gateway.mac, port, latencyMs, lossPercent });
                }
            }
        }
        const outdated: string[] = [];
        let known = 0;
        if (catalog.has('getFirmwareDetails')) {
            for (const device of devices.slice(0, 20)) {
                const info = await client.getFirmwareDetails(device.mac, siteId).catch(() => null);
                if (!info || typeof info !== 'object') continue;
                const f = info as Record<string, unknown>;
                const update = newer(f.curFwVer ?? f.currentVersion, f.lastFwVer ?? f.lastVersion);
                if (update === undefined) continue;
                known++;
                if (update) outdated.push(device.mac);
            }
        }
        if (known < devices.length) gaps.push('firmware coverage');
        return {
            controller: name,
            siteId,
            status: gaps.length ? 'partial' : 'ok',
            devices: devices.length,
            disconnected,
            unknown,
            wan,
            outdated,
            firmwareUnknown: devices.length - known,
            gaps: [...new Set(gaps)],
        };
    } catch {
        return { controller: name, status: 'unavailable' };
    }
}
export function mergeControllers(members: Registered[]): ToolCatalog {
    const catalog: ToolCatalog = new Map();
    const names = members.map((m) => m.name);
    const tools = new Set(members.flatMap((m) => Array.from(m.catalog.keys())));
    for (const name of tools) {
        const available = members.filter((m) => m.catalog.has(name));
        const selected = available.find((m) => m.catalog.get(name)?.annotations?.destructiveHint) ?? available[0];
        const tool = selected.catalog.get(name)!;
        if (name === 'getServerInfo') {
            catalog.set(name, {
                ...tool,
                handler: async (args, extra) => structuredResult({ ...(await tool.handler(args, extra)).structuredContent, multiController: true }),
            });
            continue;
        }
        catalog.set(name, {
            ...tool,
            inputSchema: tool.inputSchema.safeExtend({ controller: z.enum(available.map((m) => m.name)) }),
            handler: async ({ controller, ...args }, extra) => {
                const target = available.find((m) => m.name === controller)?.catalog.get(name);
                if (!target) throw new Error('Tool unavailable on this controller.');
                return target.handler(await target.inputSchema.parseAsync(args), extra);
            },
        });
    }
    catalog.set('listControllers', {
        description: 'List configured controller aliases, write exposure and default site availability. No credentials or host addresses.',
        annotations: read,
        inputSchema: z.strictObject({}),
        handler: () =>
            Promise.resolve(
                toToolResult(
                    members.map((m) => ({
                        controller: m.name,
                        defaultSite: Boolean(m.options.siteId),
                        writesEnabled: [...m.catalog.values()].some((t) => t.annotations?.destructiveHint),
                        tools: m.catalog.size,
                    }))
                )
            ),
    });
    const selection = z.strictObject({ controller: z.enum(names), siteId: z.string().min(1).optional() });
    catalog.set('compareControllers', {
        description:
            'Compare current WAN latency and loss, disconnected device counts and newer firmware across controllers. Uses default sites unless specified. First 20 firmware checks per site. Missing evidence stays unknown.',
        annotations: read,
        inputSchema: z.strictObject({ targets: z.array(selection).min(1).max(12).optional() }),
        handler: (args, extra) =>
            trackRead(extra, 'controller comparison', async () => {
                const targets =
                    (args.targets as z.infer<typeof selection>[] | undefined) ?? names.map((controller) => ({ controller, siteId: undefined }));
                if (new Set(targets.map((t) => t.controller)).size !== targets.length) throw new Error('Choose each controller once.');
                const results = [];
                for (let i = 0; i < targets.length; i += 3) {
                    extra.signal.throwIfAborted();
                    results.push(
                        ...(await Promise.all(targets.slice(i, i + 3).map((t) => compare(members.find((m) => m.name === t.controller)!, t.siteId))))
                    );
                }
                results.sort((a, b) => (b.disconnected ?? -1) - (a.disconnected ?? -1));
                return toToolResult({
                    controllers: results,
                    collectionComplete: results.every((r) => r.status === 'ok'),
                    order: 'Disconnected count descending. Missing evidence is not zero.',
                });
            }),
    });
    return catalog;
}
