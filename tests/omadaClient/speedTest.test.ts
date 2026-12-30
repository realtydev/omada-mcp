import { describe, expect, it, vi } from 'vitest';
import { MonitoringOperations } from '../../src/omadaClient/monitoring.js';
import { WanSpeedTest } from '../../src/omadaClient/speedTest.js';
import { ToolAccessPolicy } from '../../src/server/toolPolicy.js';

vi.mock('node:timers/promises', async (original) => ({
    ...(await original<typeof import('node:timers/promises')>()),
    setTimeout: async () => undefined,
}));

const gatewayMac = 'AA-BB-CC-DD-EE-FF';
const args = { gatewayMac, portUuid: 'wan-a', dryRun: false };
const available = { result: { gatewayMac, portUuids: ['wan-a'] } };
const missing = Object.assign(new Error('missing'), { status: 404 });
function setup() {
    const request = vi.fn();
    const get = vi.fn();
    const fetchPaginated = vi.fn();
    const api = { request, get, fetchPaginated, ensureSuccess: (r: { result: unknown }) => r.result } as never;
    const site = { resolveSiteId: () => 's' } as never;
    const monitor = new MonitoringOperations(api, site, (p) => p);
    const speed = new WanSpeedTest(api, site, (p) => p, monitor);
    return { request, get, fetchPaginated, monitor, speed };
}
describe('WAN bandwidth tests', () => {
    it('requires read access to results and ports and network write access', () => {
        const tool = 'startGatewayWanSpeedTest';
        expect(new ToolAccessPolicy('read-only').allowsTool(tool)).toBe(false);
        expect(new ToolAccessPolicy('full', 'network:rw').allowsTool(tool)).toBe(false);
        expect(new ToolAccessPolicy('full', 'network:rw,monitoring:r').allowsTool(tool)).toBe(true);
    });
    it('previews only via GET and refuses a stale or unspecified target', async () => {
        const { speed, request } = setup();
        request.mockResolvedValue(available);
        expect(await speed.run({ gatewayMac })).toMatchObject({ dryRun: true, physical: ['wan-a'] });
        await expect(speed.run({ ...args, portUuid: 'gone' })).rejects.toThrow('unavailable');
        await expect(speed.run({ gatewayMac, dryRun: false })).rejects.toThrow('select');
        expect(request.mock.calls.every(([c]) => c.method === 'GET')).toBe(true);
    });
    it('refuses site inventory with an unknown or different gateway before sending any start', async () => {
        for (const other of [undefined, 'AA-BB-CC-DD-EE-00']) {
            const { speed, request } = setup();
            request.mockResolvedValueOnce({ result: {} }).mockResolvedValueOnce({ result: { portUuids: ['wan-a'], gatewayMac: other } });
            await expect(speed.run(args)).rejects.toThrow('gateway');
            expect(request.mock.calls.map(([c]) => c.method)).toEqual(['GET', 'GET']);
        }
    });
    it('rejects conflicting numeric IDs and stale samples in the same second', async () => {
        const { speed, request, get } = setup();
        const time = 1800000000123;
        const sample = { time, status: 1, up: 12, virtualWanEntryId: 7 };
        request
            .mockResolvedValueOnce(available)
            .mockResolvedValueOnce({ result: { wanPorts: [{ virtualWanId: 'v', virtualEntryId: 7 }] } })
            .mockResolvedValueOnce({ result: {} })
            .mockResolvedValueOnce({
                result: {
                    data: [
                        { ...sample, time: time - 1 },
                        { ...sample, virtualWanEntryId: 8 },
                        { ...sample, portId: 2 },
                    ],
                },
            });
        get.mockResolvedValueOnce({ result: { status: 1, portSpeedResults: [{ ...sample, virtualWanEntryId: 8 }] } });
        const now = vi.spyOn(Date, 'now').mockReturnValue(time);
        try {
            expect(await speed.run({ gatewayMac, virtualWanId: 'v', dryRun: false })).toMatchObject({ started: true, verified: false });
        } finally {
            now.mockRestore();
        }
    });
    it('matches a live numeric port ID only through the selected inventory entry', async () => {
        const { speed, request, get } = setup();
        request.mockResolvedValueOnce({ result: { wanPortSettings: [{ portUuid: 'wan-a', portId: 3 }] } }).mockResolvedValueOnce({ result: {} });
        get.mockImplementation(async () => ({
            result: {
                status: 1,
                portSpeedResults: [
                    { time: Date.now(), up: 1, portId: 2 },
                    { time: Date.now(), up: 9, portId: 3 },
                ],
            },
        }));
        expect(await speed.run(args)).toMatchObject({ verified: true, source: 'live', sample: { portId: 3, up: 9 } });
    });
    it('maps opaque dispatch IDs to WAN status ports by unique name, never by list order', async () => {
        const { speed, request, get } = setup();
        const inventory = {
            result: {
                wanPortSettings: [
                    { portId: 'wan-a', portName: 'ISP A' },
                    { portId: 'wan-b', portName: 'ISP B' },
                ],
            },
        };
        const links = {
            result: [
                { port: 1, name: 'ISP B' },
                { port: 4, name: 'ISP A' },
            ],
        };
        request.mockResolvedValueOnce(inventory).mockResolvedValueOnce(inventory).mockResolvedValueOnce({ result: {} });
        get.mockResolvedValueOnce(links)
            .mockResolvedValueOnce(links)
            .mockImplementation(async () => ({ result: { status: 1, portSpeedResults: [{ time: Date.now(), up: 9, portId: 4 }] } }));
        expect(await speed.run({ gatewayMac })).toMatchObject({
            physicalLinks: [
                { portUuid: 'wan-a', port: 4 },
                { portUuid: 'wan-b', port: 1 },
            ],
        });
        expect(get).toHaveBeenCalledWith('/sites/s/gateways/' + gatewayMac + '/wan-status');
        expect(await speed.run(args)).toMatchObject({ verified: true, source: 'live', sample: { portId: 4 } });
    });
    it.each(['live', 'history'])('recognizes a longer physical measurement on a fast gateway clock via %s', async (source) => {
        const { speed, request, get } = setup();
        const start = 1800000000;
        let elapsed = 0;
        const now = vi.spyOn(Date, 'now').mockImplementation(() => (start + elapsed) * 1000);
        const sample = { portId: 1, virtualWanEntryId: 0, status: 1, time: start + 51, down: 1000, up: 900 };
        const data = [{ ...sample, time: start + 35 }, { ...sample, virtualWanEntryId: 9 }, sample];
        request
            .mockResolvedValueOnce({ result: { portUuids: ['1'] } })
            .mockResolvedValueOnce({ result: {} })
            .mockResolvedValueOnce({ result: { data } });
        get.mockImplementation(async () => {
            const time = start + elapsed + 17;
            elapsed += 2;
            if (elapsed <= 34) return { result: { status: 2, portSpeedResults: [{ portId: 1, virtualWanEntryId: 0, status: 2, time }] } };
            return { result: source === 'live' ? { status: 1, portSpeedResults: data } : { status: 0, portSpeedResults: [] } };
        });
        try {
            expect(await speed.run({ ...args, portUuid: '1' })).toMatchObject({ verified: true, source, sample });
            expect(get).toHaveBeenCalledTimes(18);
            expect(request.mock.calls.filter(([c]) => c.url.endsWith('/speedTest'))).toHaveLength(1);
        } finally {
            now.mockRestore();
        }
    });
    it('does not replay an uncertain start or an authorization failure', async () => {
        for (const error of [new Error('timeout'), Object.assign(new Error('forbidden'), { status: 403 })]) {
            const { speed, request } = setup();
            request.mockResolvedValueOnce(available).mockRejectedValueOnce(error);
            await expect(speed.run(args)).rejects.toThrow(error.message);
            expect(request).toHaveBeenCalledTimes(2);
            expect(request.mock.calls[1][1]).toBe(false);
        }
    });
    it('allows a route fallback after an HTTP 404 and can return immediately', async () => {
        const { speed, request, get } = setup();
        request
            .mockResolvedValueOnce({ result: {} })
            .mockResolvedValueOnce(available)
            .mockRejectedValueOnce(missing)
            .mockResolvedValueOnce({ result: { deviceMac: gatewayMac } });
        expect(await speed.run({ ...args, wait: false })).toMatchObject({ started: true, verified: false });
        expect(request.mock.calls.at(-1)?.[0]).toMatchObject({
            url: '/sites/s/gateways/' + gatewayMac + '/speed-test',
            data: { portUuidList: ['wan-a'], virtualWanIdList: [] },
        });
        expect(get).not.toHaveBeenCalled();
    });
    it('polls through 4 and 2 and selects fresh history for the requested port', async () => {
        const { speed, request, get } = setup();
        const sample = { time: 1800000000100, up: 20, down: 70, latency: 2, status: 1 };
        request
            .mockResolvedValueOnce(available)
            .mockResolvedValueOnce({ result: {} })
            .mockResolvedValueOnce({ result: { data: [{ ...sample, time: 1 }, sample] } });
        for (const status of [4, 2, 1]) get.mockResolvedValueOnce({ result: { status, portSpeedResults: [] } });
        const now = vi.spyOn(Date, 'now').mockReturnValue(sample.time);
        const result = await speed.run(args).finally(() => now.mockRestore());
        expect(result).toMatchObject({ verified: true, source: 'history', sample });
        expect(request.mock.calls[2][0].data).toEqual({ portUuid: 'wan-a', currentPage: 1, currentPageSize: 10 });
        expect(get).toHaveBeenCalledTimes(3);
    }, 10000);
    it('refuses stale history and supports a virtual WAN', async () => {
        const { speed, request, get } = setup();
        request
            .mockResolvedValueOnce(available)
            .mockResolvedValueOnce({ result: { wanPorts: [{ virtualWanId: 'v' }] } })
            .mockResolvedValueOnce({ result: {} })
            .mockResolvedValueOnce({ result: { data: [{ time: 1, status: 1, down: 20 }] } });
        get.mockResolvedValueOnce({ result: { status: 1 } });
        expect(await speed.run({ gatewayMac, virtualWanId: 'v', dryRun: false })).toMatchObject({ started: true, verified: false });
        expect(request.mock.calls[2][0].data).toEqual({ portUuidList: [], virtualWanIdList: ['v'] });
    });
    it('falls back for VPN pagination and saved result paths only when missing', async () => {
        const { monitor, get, fetchPaginated } = setup();
        fetchPaginated.mockRejectedValueOnce(missing).mockResolvedValueOnce([]);
        await monitor.listVpnConnections({ kind: 'server', vpnType: 0 });
        expect(fetchPaginated).toHaveBeenLastCalledWith('/sites/s/setting/vpn/stats/servers', { 'filters.vpnType': 0 }, 100);
        get.mockRejectedValueOnce(missing).mockResolvedValueOnce({ result: { status: 0 } });
        await monitor.getGatewayWanSpeedTestResults(gatewayMac);
        expect(get).toHaveBeenLastCalledWith('/sites/s/gateways/' + gatewayMac + '/speed-test-result');
    });
});
