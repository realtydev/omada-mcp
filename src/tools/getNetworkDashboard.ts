import { readFile } from 'node:fs/promises';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { OmadaClient } from '../omadaClient/index.js';
import { structuredResult, wrapToolHandler } from '../server/common.js';
import { trackRead } from '../server/readOptions.js';

const uri = 'ui://omada/network.html';
const mimeType = 'text/html;profile=mcp-app';
export async function dashboardHtml(demo?: unknown) {
    const [template, styles, script] = await Promise.all(
        ['html', 'css', 'js'].map((ext) => readFile(new URL('../../views/network.' + ext, import.meta.url), 'utf8'))
    );
    const html = template.replace('/*styles*/', () => styles).replace('/*script*/', () => script);
    return demo
        ? html.replace(
              '<!--sample-->',
              () => '<script type="application/json" id="sample">' + JSON.stringify(demo).replaceAll('<', '\\u003c') + '</script>'
          )
        : html;
}
export function registerDashboardView(server: McpServer) {
    server.registerResource('Network dashboard', uri, { mimeType }, async () => ({
        contents: [{ uri, mimeType, text: await dashboardHtml(), _meta: { ui: { csp: { connectDomains: [], resourceDomains: [] } } } }],
    }));
}

type Row = Record<string, unknown>;
const row = (value: unknown): Row => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : {});
const rows = (value: unknown): Row[] => (Array.isArray(value) ? value.map(row) : []);
const data = (sections: Row, key: string) => row(sections[key]).data;
const pick = (item: Row, keys: string) =>
    Object.fromEntries(
        keys.split(' ').flatMap<[string, unknown]>((key) => {
            const v = item[key];
            return typeof v === 'string'
                ? [[key, v.slice(0, 180)]]
                : typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))
                  ? [[key, v]]
                  : [];
        })
    );
const mac = (value: unknown) => (typeof value === 'string' ? value.replace(/[:-]/g, '').toLowerCase() : '');

function wanReadings(sections: Row) {
    const gateways = rows(row(data(sections, 'wan')).gateways);
    const reports = gateways.map((g) => row(row(g.report).sections));
    const links = reports.flatMap((s, i) =>
        rows(data(s, 'status')).map((link) => ({ ...pick(gateways[i], 'gatewayMac'), ...pick(link, 'name port status latency loss') }))
    );
    // ISP history is site-wide and repeated on each gateway.
    const isp = reports.map((s) => rows(data(s, 'ispHistory'))).find((r) => r.length) ?? [];
    return { links, isp };
}

export async function collectDashboard(client: OmadaClient, siteId?: string) {
    const report = await client.diagnoseNetwork({ siteId });
    const opts = { siteId: report.siteId, maxSamples: 72 };
    const [traffic, wifi, tree] = await Promise.all([
        client.getTrafficHistory(opts).catch(() => undefined),
        client.getWifiHistory(opts).catch(() => undefined),
        client.getSiteTopology(report.siteId).catch(() => undefined),
    ]);
    const sections: Row = report.sections;
    const gaps = Object.entries(sections)
        .filter(([, s]) => row(s).status !== 'ok')
        .map(([key]) => key);
    if (report.observationsTruncated) gaps.push('findings truncated');
    const limit = (items: Row[], name: string, n = 100) => {
        if (items.length > n) gaps.push(name + ' truncated');
        return items.slice(0, n);
    };
    const inventory = rows(data(sections, 'devices'));
    const byMac = new Map(inventory.map((d) => [mac(d.mac), d]));
    const devices: Row[] = [];
    const visit = (nodes: Row[], depth: number, parent?: string) => {
        for (const node of nodes) {
            if (devices.length >= 100 || depth > 12) {
                gaps.push('topology truncated');
                break;
            }
            const id = mac(node.mac);
            const device = byMac.get(id) ?? node;
            byMac.delete(id);
            devices.push({ ...pick(device, 'name model mac type status'), depth, parent, ...pick(row(node.wireUpLink), 'linkSpeed') });
            visit(rows(node.successors), depth + 1, String(device.name ?? device.mac ?? 'Unknown').slice(0, 100));
        }
    };
    visit(rows(row(tree).topologyArray), 0);
    if (!devices.length) gaps.push('topology paths');
    for (const d of byMac.values()) devices.push({ ...pick(d, 'name model mac type status'), unplaced: true });
    const { links, isp } = wanReadings(sections);
    const t = row(traffic?.sections),
        w = row(wifi?.sections);
    for (const [key, section] of [
        ['traffic', t.traffic],
        ['channels', w.channels],
        ['interference', w.interference],
    ] as const) {
        if (row(section).status !== 'ok' || row(section).truncated) gaps.push(key);
    }
    const channels = row(data(w, 'channels')),
        interference = row(data(w, 'interference'));
    const bands = ['2g', '5g', '6g'];
    const sample = (series: unknown, keys: string) => limit(rows(row(series).data), 'samples', 72).map((r) => pick(r, keys));
    const health = row(data(sections, 'nativeHealth'));
    const timeline = row(data(row(health.sections), 'timeline'));
    const unavailableRfScans = rows(row(data(sections, 'wifi')).aps).filter((ap) => row(ap.rf).status === 'unavailable').length;
    const display = {
        ...(unavailableRfScans ? { unavailableRfScans } : {}),
        ...(timeline.availableScores === 0 ? { healthScoresUnavailable: true } : {}),
        devices: limit(devices, 'devices'),
        clients: limit(rows(data(sections, 'clients')), 'clients').map((r) => pick(r, 'name mac wireless ssid apName rssi snr')),
        ports: limit(rows(row(data(sections, 'switchPorts')).ports), 'ports', 128).map((p) => ({
            ...pick(p, 'switchName switchMac port portName'),
            ...pick(row(p.operational), 'linkUp'),
            ...pick(row(p.portStatus), 'linkStatus'),
            ...pick(row(p.poeUsage), 'poePower'),
        })),
        links: limit(links, 'WAN links'),
        latency: limit(isp, 'ISP ports', 8).map((r) => ({ ...pick(r, 'portId'), samples: sample(r.samples, 'time latency') })),
        traffic: ['apTrafficActivities', 'switchTrafficActivities'].map((key) => ({
            key,
            samples: sample(row(data(t, 'traffic'))[key], 'time txData rxData dxData'),
        })),
        channels: limit(
            bands.flatMap((band) =>
                rows(channels['channels' + band] ?? channels[band + ' channel stat'])
                    .filter((r) => Number.isFinite(r.channelUtilization) || Number.isFinite(r.clientNum))
                    .map((r) => ({
                        band,
                        ...pick(r, 'channel channelUtilization clientNum'),
                    }))
            ),
            'channels'
        ),
        interference: limit(
            [...bands, '5g2'].flatMap((band) => rows(interference['apInterference' + band]).map((r) => ({ band, ...pick(r, 'mac name interUtil') }))),
            'interference'
        ),
        findings: report.observations.map((o) => ({
            ...pick({ ...o }, 'severity code message basis'),
            nextTool: o.nextTool?.name,
            details: pick(
                row(o.details),
                'name mac apName apMac ssid rssiDbm snrDb thresholdDbm switchMac switchName gatewayMac port status internetState freshness updatedAt reportedAt clearedAt'
            ),
            evidence: o.evidence.slice(0, 8).map((e) => String(e).slice(0, 250)),
        })),
    };
    return {
        siteId: report.siteId,
        capturedAt: report.capturedAt,
        summary: report.summary,
        collectionComplete: report.collectionComplete && !gaps.length,
        gaps: [...new Set(gaps)],
        limitations: report.limitations,
        ...display,
    };
}

export function registerDashboard(server: McpServer, client: OmadaClient) {
    server.registerTool(
        'getNetworkDashboard',
        {
            description:
                'Explore site topology, WAN latency, traffic, AP channel use and interference, PoE ports, clients and findings. Bounded controller observations with a text fallback. Read only.',
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
            inputSchema: z.strictObject({ siteId: z.string().min(1).optional() }),
            _meta: { ui: { resourceUri: uri } },
        },
        wrapToolHandler('getNetworkDashboard', ({ siteId }, extra) =>
            trackRead(extra, 'site dashboard', async () => structuredResult(await collectDashboard(client, siteId)))
        )
    );
}
