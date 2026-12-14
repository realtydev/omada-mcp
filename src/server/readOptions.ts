import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { readContext } from '../utils/readContext.js';
import { type ToolExtra, toToolResult } from './common.js';
import type { ToolCatalog } from './toolCatalog.js';

type Row = Record<string, unknown>;
const keys = z
    .array(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/))
    .min(1)
    .max(32);
const shape = {
    detail: z.enum(['summary', 'standard', 'full']).optional(),
    include: keys.optional().describe('Select report sections, e.g. wan and wifi.'),
    fields: keys.optional().describe('Select fields on inventory rows or report keys.'),
    offset: z.number().int().nonnegative().optional(),
    maxResults: z.number().int().min(1).max(1000).optional(),
    maxBytes: z.number().int().min(512).max(8_388_608).optional().describe('Maximum serialized result bytes. Reduce the page size if truncated.'),
};
const controls = z.object(shape);
type Controls = z.infer<typeof controls>;
const isRow = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value);
const preserve = new Set([
    'status',
    'collectionComplete',
    'limitations',
    'warnings',
    'truncated',
    'capturedAt',
    'completedAt',
    'source',
    'observationsTruncated',
    'notes',
    'reason',
    'comparison',
    'siteId',
    'queryWindow',
    'queryWindows',
]);
const supported =
    /^(diagnose[A-Z].*|list[A-Z].*|get(WlanGroupList|SsidList|LanProfileList|LanNetworkList|ThreatList|SiteDashboard|SiteTopology|TrafficHistory|WifiHistory|SwitchPortOverview|ApRadios|ClientHistory|ClientApplicationTraffic))$/;

function project(value: unknown, opts: Controls) {
    const detail = opts.detail ?? 'full';
    const offset = opts.offset ?? 0;
    const limit = opts.maxResults ?? (detail === 'summary' ? 5 : detail === 'standard' ? 30 : Infinity);
    const pages: Record<string, { total: number; nextOffset?: number }> = {};
    const omitted: string[] = [];
    const take = (key: string, items: unknown[]) => {
        const end = offset + limit;
        pages[key] = { total: items.length, ...(end < items.length ? { nextOffset: end } : {}) };
        const rows = items.slice(offset, end);
        return rows.map((row) =>
            !isRow(row) || !opts.fields ? row : Object.fromEntries(Object.entries(row).filter(([k]) => opts.fields?.includes(k) || preserve.has(k)))
        );
    };
    const filter = (input: Row, path = ''): Row => {
        const output: Row = Object.create(null);
        for (const [key, item] of Object.entries(input)) {
            const id = path + key;
            if (key === 'sections' && isRow(item)) {
                output.sections = Object.fromEntries(
                    Object.entries(item).flatMap(([name, section]) => {
                        if (!path && opts.include && !opts.include.includes(name)) {
                            omitted.push('sections.' + name);
                            return [];
                        }
                        if (!isRow(section)) return [[name, section]];
                        const { data, ...meta } = section;
                        if (detail === 'summary') {
                            if (data !== undefined) omitted.push('sections.' + name + '.data');
                            return [[name, meta]];
                        }
                        return [
                            [
                                name,
                                {
                                    ...meta,
                                    data: Array.isArray(data)
                                        ? take('sections.' + name, data)
                                        : isRow(data)
                                          ? filter(data, 'sections.' + name + '.')
                                          : data,
                                },
                            ],
                        ];
                    })
                );
            } else if (
                !preserve.has(key) &&
                ((opts.fields && !opts.fields.includes(key) && !Array.isArray(item)) ||
                    (!path && opts.include && !input.sections && !opts.include.includes(key)) ||
                    (key === 'snapshot' && detail !== 'full') ||
                    (detail === 'summary' && isRow(item) && key !== 'summary' && key !== 'policy'))
            ) {
                omitted.push(id);
            } else output[key] = !preserve.has(key) && Array.isArray(item) ? take(id, item) : item;
        }
        return output;
    };
    const data = Array.isArray(value) ? take('items', value) : isRow(value) ? filter(value) : value;
    return {
        data,
        pages,
        omitted,
        fields: opts.fields,
        truncated: omitted.length > 0 || Boolean(opts.fields) || offset > 0 || Object.values(pages).some((p) => p.nextOffset !== undefined),
    };
}

function format(result: CallToolResult, opts: Controls, ceiling?: number): CallToolResult {
    if (result.isError || (!ceiling && !Object.keys(opts).length)) return result;
    const budget = Math.min(opts.maxBytes ?? Infinity, ceiling ?? Infinity);
    const fits = (value: CallToolResult) => Buffer.byteLength(JSON.stringify(value)) <= budget;
    const block = result.content[0];
    if (!block || block.type !== 'text') return result;
    if (!Object.keys(opts).length && fits(result)) return result;
    const value = JSON.parse(block.text);
    const projected = project(value, opts);
    const response = toToolResult(projected);
    if (fits(response)) return response;
    // Shrink a row page without splitting a record, JSON string or multi-byte character.
    if (Array.isArray(value) || isRow(value)) {
        const count = Array.isArray(value) ? value.length : Math.max(0, ...Object.values(projected.pages).map((p) => p.total));
        let low = 1,
            high = Math.min(count, opts.maxResults ?? (opts.detail === 'summary' ? 5 : opts.detail === 'standard' ? 30 : 1000)),
            best;
        while (low <= high) {
            const mid = Math.floor((low + high) / 2);
            const attempt = toToolResult(project(value, { ...opts, maxResults: mid }));
            if (fits(attempt)) {
                best = attempt;
                low = mid + 1;
            } else high = mid - 1;
        }
        if (best) return best;
    }
    return toToolResult({
        truncated: true,
        collectionComplete: false,
        maxBytes: budget,
        reason: 'Response exceeds budget. Narrow fields, sections or time range, or request summary detail.',
    });
}

// Fixed-format views and saved records must be returned intact or explicitly unavailable.
export function limitReport(catalog: ToolCatalog, name: string, ceiling?: number) {
    const tool = catalog.get(name);
    if (!tool || !ceiling) return;
    const run = tool.handler;
    tool.handler = async (args, extra) => {
        const result = await run(args, extra);
        if (Buffer.byteLength(JSON.stringify(result)) <= ceiling) return result;
        return toToolResult({
            truncated: true,
            collectionComplete: false,
            maxBytes: ceiling,
            reason: 'Report exceeds the configured response budget. Request a smaller selection or a summary with diagnoseNetwork.',
        });
    };
}

export async function trackRead<T>(extra: ToolExtra, name: string, read: () => Promise<T>): Promise<T> {
    const token = extra._meta?.progressToken;
    let step = 0;
    const notify = (message: string) => {
        if (token === undefined || extra.signal?.aborted) return;
        void extra
            .sendNotification({ method: 'notifications/progress', params: { progressToken: token, progress: ++step, message } })
            .catch(() => undefined);
    };
    extra.signal?.throwIfAborted();
    notify('Collecting ' + name);
    let reads = 0;
    const result = await readContext.run(
        {
            signal: extra.signal,
            progress: () => {
                if (++reads === 1 || reads % 5 === 0) notify('Controller reads completed: ' + reads);
            },
        },
        read
    );
    extra.signal?.throwIfAborted();
    notify('Completed ' + name);
    return result;
}

export function enableReadOptions(catalog: ToolCatalog, ceiling?: number) {
    for (const [name, tool] of catalog) {
        if (!supported.test(name) || !tool.annotations?.readOnlyHint || tool.outputSchema) continue;
        const run = tool.handler;
        tool.inputSchema = tool.inputSchema.safeExtend(shape);
        tool.handler = (args, extra) => {
            const request = { ...args };
            const opts = controls.parse(args);
            for (const key of Object.keys(shape)) delete request[key];
            return trackRead(extra, name, async () => format(await run(request, extra), opts, ceiling));
        };
    }
}
