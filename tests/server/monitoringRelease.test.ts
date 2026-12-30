import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it, vi } from 'vitest';
import { createServer } from '../../src/server/common.js';

async function session(options: Parameters<typeof createServer>[1] = {}) {
    const api = {
        readSite: vi.fn(async (name?: string) => (name === 'Office' ? 'office' : 'default')),
        listClients: vi.fn(async () => [
            { name: 'Laptop', ssid: 'Staff', rssi: -75 },
            { name: 'Tablet', ssid: 'Staff', rssi: -52 },
        ]),
        listControllerAudit: vi.fn(async () => ({ page: 1, totalRows: 1, events: [{ time: 123 }] })),
        getFleetSummary: vi.fn(async () => ({ totalSites: 1, inventory: [{ siteId: 's', devices: 2 }] })),
        getFirmwareOverview: vi.fn(async () => ({ inventory: { data: [] }, warnings: [] })),
        listIncidents: vi.fn(async () => ({ incidents: [] })),
        getNetworkReport: vi.fn(async () => ({ tabs: [] })),
        startGatewayWanSpeedTest: vi.fn(async (options: { dryRun: boolean }) => ({ dryRun: options.dryRun })),
    };
    const server = createServer(api as never, options);
    const client = new Client({ name: 'release-check', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    return {
        api,
        client,
        close: async () => {
            await client.close();
            await server.close();
        },
    };
}

describe('monitoring through MCP', () => {
    it('routes exact site names and client filters only for permitted reads', async () => {
        const { api, client, close } = await session();
        try {
            const result = await client.callTool({
                name: 'listClients',
                arguments: { siteId: 'name:Office', query: 'lap', maxRssi: -70, ssid: 'Staff' },
            });
            expect(api.readSite).toHaveBeenCalledWith('Office');
            expect(api.listClients).toHaveBeenCalledWith('office');
            expect(JSON.stringify(result.content)).toContain('Laptop');
            expect(JSON.stringify(result.content)).not.toContain('Tablet');
            const args = { gatewayMac: 'AA-BB-CC-DD-EE-FF' };
            expect(
                (await client.callTool({ name: 'startGatewayWanSpeedTest', arguments: { ...args, siteId: 'name:Office', dryRun: false } })).isError
            ).toBe(true);
            expect(api.startGatewayWanSpeedTest).not.toHaveBeenCalled();
            await client.callTool({ name: 'startGatewayWanSpeedTest', arguments: args });
            expect(api.startGatewayWanSpeedTest.mock.calls[0][0]).toMatchObject({ dryRun: true, wait: true });
        } finally {
            await close();
        }
    });
    it('returns structured audit and fleet pages, firmware results and exact incident codes', async () => {
        const { api, client, close } = await session({ toolProfile: 'read-only' });
        try {
            const audit = await client.callTool({ name: 'listControllerAudit', arguments: {} });
            expect(audit.structuredContent).toMatchObject({ page: 1, events: [{ time: 123 }] });
            expect(api.listControllerAudit).toHaveBeenCalledWith({ page: 1, pageSize: 50 });
            expect((await client.callTool({ name: 'getFleetSummary', arguments: {} })).structuredContent).toMatchObject({ totalSites: 1 });
            const firmware = await client.callTool({ name: 'getFirmwareOverview', arguments: {} });
            expect(JSON.stringify(firmware.content)).toContain('inventory');
            expect((await client.callTool({ name: 'listIncidents', arguments: { anomalyCode: '01001001' } })).isError).toBeFalsy();
            expect(api.listIncidents).toHaveBeenCalledWith(expect.objectContaining({ anomalyCode: '01001001' }));
        } finally {
            await close();
        }
    });
    it('reports oversized structured pages without violating the output schema', async () => {
        const { api, client, close } = await session({ responseMaxBytes: 512 });
        try {
            api.listControllerAudit.mockResolvedValueOnce({ page: 1, totalRows: 100, events: Array(100).fill({ time: 123 }) });
            const result = await client.callTool({ name: 'listControllerAudit', arguments: {} });
            expect(result.isError).toBe(true);
            expect(JSON.stringify(result.content)).toContain('truncated');
        } finally {
            await close();
        }
    });
    it('keeps compact reports available without exposing starts or unauthorized site reads', async () => {
        const { api, client, close } = await session({ toolProfile: 'read-only', toolCategories: 'monitoring:r', catalogMode: 'compact' });
        const call = (name: string, args = {}) => client.callTool({ name: 'callTool', arguments: { name, arguments: args } });
        try {
            expect((await call('startGatewayWanSpeedTest')).isError).toBe(true);
            expect((await call('listControllerAudit')).isError).toBe(true);
            expect((await call('getNetworkReport', { siteId: 'name:Office' })).isError).toBe(true);
            expect(api.readSite).not.toHaveBeenCalled();
            expect((await call('getNetworkReport', { siteId: 's' })).isError).toBeFalsy();
            expect(api.getNetworkReport).toHaveBeenCalledTimes(1);
        } finally {
            await close();
        }
    });
});
