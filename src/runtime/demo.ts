import { writeFile } from 'node:fs/promises';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { OmadaClient } from '../omadaClient/index.js';
import { NetworkOperations } from '../omadaClient/network.js';
import { ssidChangeReceiptSchema } from '../omadaClient/networkChange.js';
import { compareDiagnosticSnapshots, diagnosticSnapshot, validateDiagnosticBaseline } from '../omadaClient/networkDiagnosticComparison.js';
import type { RequestHandler } from '../omadaClient/request.js';
import { SiteOperations } from '../omadaClient/site.js';
import { createServer } from '../server/common.js';
import { collectDashboard, dashboardHtml } from '../tools/getNetworkDashboard.js';
import { initLogger } from '../utils/logger.js';

export const scenarios = ['slow-wifi', 'outage', 'healthy'] as const;
type Scenario = (typeof scenarios)[number];
const siteId = 'studio',
    controllerId = 'demo',
    wlanId = 'main',
    ssidId = 'guest';
const ok = (data: unknown) => ({ status: 'ok' as const, truncated: false, data });
const mac = (n: number) => '02-00-00-00-00-' + String(n).padStart(2, '0');

// No HTTP client, environment configuration, discovery or generic calls in this mode.
export function demoController(scenario: Scenario = 'slow-wifi') {
    const capturedAt = Date.now(),
        end = Math.floor(capturedAt / 1000);
    const slow = scenario === 'slow-wifi',
        down = scenario === 'outage';
    const devices = ['Studio gateway', 'Core switch', 'Reception', 'Workshop'].map((name, i) => ({
        name,
        mac: mac(i + 1),
        type: ['gateway', 'switch', 'ap', 'ap'][i],
        model: ['ER7206', 'SG2210P', 'EAP650', 'EAP610'][i],
        status: down && i === 3 ? 0 : 1,
    }));
    const clients = ['Tablet', 'Design laptop', 'Front desk', 'Printer', 'Sensor', 'Video call', 'Phone', 'Workshop PC'].map((name, i) => {
        const ap = devices[i % 2 && !down ? 3 : 2];
        return {
            name,
            mac: mac(i + 10),
            wireless: i !== 7,
            ...(i === 7
                ? {}
                : { apMac: ap.mac, apName: ap.name, ssid: 'Studio', rssi: slow && i === 1 ? -82 : -44 - i * 3, snr: slow && i === 1 ? 12 : 39 - i }),
        };
    });
    const ports = Array.from({ length: 8 }, (_, i) => ({
        switchName: devices[1].name,
        switchMac: mac(2),
        port: i + 1,
        portName: ['Reception', 'Workshop', 'Desk', 'Printer', 'PC', '', '', 'Uplink'][i],
        operational: { linkUp: (i < 5 && !(down && i === 1)) || i === 7 },
        poeUsage: { poePower: i === 0 ? 8.3 : i === 1 && !down ? 6.8 : 0 },
    }));
    const topology = {
        lastUpdateTime: capturedAt,
        topologyArray: [
            {
                ...devices[0],
                successors: [
                    {
                        ...devices[1],
                        wireUpLink: { linkSpeed: 1000 },
                        successors: devices
                            .slice(2)
                            .filter((d) => d.status === 1)
                            .map((d) => ({ ...d, wireUpLink: { linkSpeed: 1000 } })),
                    },
                ],
            },
        ],
    };
    const signal = slow ? 87 : 24;
    const wifi = {
        sections: {
            channels: ok({
                channels5g: [
                    { channel: 36, channelUtilization: signal, clientNum: 5 },
                    { channel: 149, channelUtilization: 19, clientNum: 2 },
                ],
                channels2g: [{ channel: 6, channelUtilization: 42, clientNum: 0 }],
            }),
            interference: ok({ apInterference5g: devices.slice(2).map((d, i) => ({ ...d, interUtil: slow && i === 1 ? 49 : 9 })) }),
        },
    };
    const status = [{ port: 1, name: 'Fiber', status: down ? 0 : 1, latency: down ? null : 18, loss: down ? 100 : 0 }];
    const times = Array.from({ length: 36 }, (_, i) => end - 3500 + 100 * i);
    const wan = {
        sections: {
            status: ok(status),
            ispHistory: ok([
                {
                    portId: 1,
                    samples: {
                        data: times.map((time, i) => ({
                            time,
                            latency: down && i > 30 ? null : 14 + Math.round(6 * Math.sin(i)) + (i % 7) + (i === 24 ? 23 : 0),
                        })),
                    },
                },
            ]),
        },
    };
    const observations = down
        ? [
              {
                  code: 'wan-loss',
                  severity: 'Warning',
                  basis: 'controller snapshot',
                  message: 'Fiber reports packet loss',
                  evidence: ['Port 1 · 100% loss', 'Workshop AP disconnected'],
                  nextTool: { name: 'diagnoseWan', arguments: { gatewayMac: mac(1) } },
              },
          ]
        : slow
          ? [
                {
                    code: 'weak-signal',
                    severity: 'Warning',
                    basis: 'controller snapshot',
                    message: 'Design laptop has a weak signal',
                    evidence: ['Workshop · −82 dBm', 'Channel 36 · 87% utilization', 'Check the client location before changing radios.'],
                    nextTool: { name: 'diagnoseClient', arguments: { clientMac: mac(11) } },
                },
            ]
          : [];
    const switchPorts = { ports, switches: [{ ...devices[1], totalPower: 61, totalPowerUsed: down ? 8.3 : 15.1 }], collectionComplete: true };
    const radioConfig = { radioSetting5g: { radioEnable: true, channel: '36', channelWidth: '5', freq: 5180, wirelessMode: 0, txPowerLevel: 1 } };
    const wifiAudit = {
        aps: devices.slice(2).map((d) => ({ ...d, radioConfig })),
        observations: slow ? observations : [],
        channels: wifi.sections.channels,
    };
    const diagnosis = {
        siteId,
        capturedAt,
        summary: {
            managedDevices: devices.length,
            connectedDevices: devices.filter((d) => d.status === 1).length,
            clients: clients.length,
            wirelessClients: 7,
        },
        collectionComplete: true,
        observations,
        sections: {
            devices: ok(devices),
            clients: ok(clients),
            wan: ok({ gateways: [{ gatewayMac: mac(1), report: wan }] }),
            switchPorts: ok(switchPorts),
            wifi: ok(wifiAudit),
            topology: ok(topology),
        },
        limitations: ['Fictional data. No live network was contacted.'],
    };
    let state: Record<string, unknown> = {
        name: 'Studio Guest',
        band: 3,
        broadcast: true,
        enable11r: false,
        guestNetEnable: true,
        mloEnable: false,
        pmfMode: 2,
        security: 0,
        vlanEnable: false,
    };
    const request = {
        get: () => Promise.resolve({ result: structuredClone(state) }),
        request: ({ data }: { data: Record<string, unknown> }) => {
            state = { ...state, ...structuredClone(data) };
            return Promise.resolve({ errorCode: 0 });
        },
        ensureSuccess: (v: { result: unknown }) => v.result,
    } as unknown as RequestHandler;
    const network = new NetworkOperations(request, new SiteOperations(request, (s) => s, siteId), (s) => s, controllerId);
    function target(wlan: string, id: string, site?: string) {
        if (wlan !== wlanId || id !== ssidId || (site && site !== siteId)) throw new Error('Demo target is studio / main / guest.');
    }
    const api = {
        listSites: () => Promise.resolve([{ siteId, name: 'Studio' }]),
        listDevices: () => Promise.resolve(devices),
        listClients: () => Promise.resolve(clients),
        getSiteTopology: () => Promise.resolve(topology),
        diagnoseNetwork: () => Promise.resolve(diagnosis),
        diagnoseWifi: () => Promise.resolve(wifiAudit),
        getSwitchPortOverview: () => Promise.resolve(switchPorts),
        getGatewayWanStatus: () => Promise.resolve(status),
        diagnoseWan: () => Promise.resolve(wan),
        getWifiHistory: () => Promise.resolve(wifi),
        getApRadios: () => Promise.resolve({ radioConfig }),
        getFirmwareDetails: (id: string) => Promise.resolve({ currentVersion: '1.1.0', lastVersion: id === mac(3) ? '1.2.0' : '1.1.0' }),
        diagnoseClient: (id: string) => {
            const item = clients.find((c) => c.mac === id.toUpperCase().replaceAll(':', '-'));
            if (!item) throw new Error('Select a demo client from listClients.');
            return Promise.resolve({ client: item, topology, observations: slow && item === clients[1] ? observations : [] });
        },
        getTrafficHistory: (opts: { start?: number; end?: number; maxSamples?: number; baseline?: unknown } = {}) => {
            const stop = opts.end ?? end,
                start = opts.start ?? stop - 3600,
                maxSamples = opts.maxSamples ?? 72;
            if (start >= stop || stop > end || stop - start > 86400) throw new Error('Select a past window of up to one day.');
            const samples = Array.from({ length: Math.min(36, maxSamples, stop - start) }, (_, i) => ({
                time: start + Math.floor((i * (stop - start)) / Math.min(36, maxSamples, stop - start)),
                txData: 30 + Math.round(17 * Math.sin(i / 3)) + (i % 9),
                rxData: 54 + Math.round(21 * Math.cos(i / 4)) + (i % 15),
            }));
            const sections = { traffic: ok({ apTrafficActivities: { data: samples }, switchTrafficActivities: { data: [] } }) };
            const snapshot = diagnosticSnapshot({
                kind: 'traffic',
                controller: controllerId,
                site: siteId,
                capturedAt,
                completedAt: capturedAt,
                start,
                end: stop,
                maxSamples,
                sections,
            });
            const baseline = validateDiagnosticBaseline(opts.baseline);
            return Promise.resolve({ sections, snapshot, comparison: baseline ? compareDiagnosticSnapshots(baseline, snapshot) : undefined });
        },
        getWlanGroupList: () => Promise.resolve([{ id: wlanId, name: 'Main' }]),
        getSsidList: (wlan: string, site?: string) => {
            target(wlan, ssidId, site);
            return Promise.resolve([{ ...state, id: ssidId }]);
        },
        getSsidDetail: (wlan: string, id: string, site?: string) => {
            target(wlan, id, site);
            return Promise.resolve({ ...state });
        },
        updateSsid: (...args: Parameters<NetworkOperations['updateSsid']>) => {
            target(args[0], args[1], args[3]);
            return network.updateSsid(...args);
        },
        rollbackNetworkChange: (value: unknown, dryRun: boolean) => {
            const receipt = ssidChangeReceiptSchema.parse(value);
            target(receipt.wlanId, receipt.ssidId, receipt.siteId);
            return network.rollbackSsidChange(receipt, dryRun);
        },
    };
    return {
        client: api as unknown as OmadaClient,
        options: {
            siteId,
            omadacId: controllerId,
            baseUrl: 'https://demo.invalid',
            availableTools: new Set([...Object.keys(api), 'getNetworkDashboard', 'getServerInfo']),
        },
    };
}

export async function runDemo(options: {
    scenario: Scenario;
    stdio?: boolean;
    html?: string;
    historyDir?: string;
    compact?: boolean;
    fleet?: boolean;
}) {
    initLogger('error', 'plain', true);
    const demo = demoController(options.scenario);
    if (options.stdio) {
        const server = createServer(demo.client, {
            ...demo.options,
            controllers: options.fleet
                ? scenarios.map((scenario, i) => {
                      const member = demoController(scenario);
                      return {
                          name: ['Home', 'Warehouse', 'Office'][i],
                          client: member.client,
                          options: {
                              ...member.options,
                              historyDirectory: options.historyDir,
                              toolProfile: i === 0 ? ('full' as const) : ('read-only' as const),
                          },
                      };
                  })
                : undefined,
            historyDirectory: options.historyDir,
            catalogMode: options.compact ? 'compact' : 'standard',
        });
        await server.connect(new StdioServerTransport());
        return;
    }
    const report = await collectDashboard(demo.client, siteId);
    if (options.html) await writeFile(options.html, await dashboardHtml(report), { flag: 'wx', mode: 0o600 });
    process.stdout.write(
        JSON.stringify(
            {
                demo: true,
                scenario: options.scenario,
                summary: report.summary,
                findings: report.findings,
                html: options.html,
                next: [
                    'Open an offline dashboard with omada-runtime demo --html studio.html',
                    'Connect an MCP client to omada-runtime demo --stdio and try network-health-check.',
                    'Use studio / main / guest for SSID previews. Only fictional state changes.',
                ],
            },
            null,
            2
        ) + '\n'
    );
}
