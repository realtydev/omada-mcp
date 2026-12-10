import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from '../../src/server/common.js';
import { ToolAccessPolicy } from '../../src/server/toolPolicy.js';

const plan = { format: 'netknife-omada/1', kind: 'plan', aps: [] };
const apMac = '02-00-00-00-00-01';

describe('AP load balancing and NetKnife MCP contracts', () => {
    const closers: Array<() => Promise<void>> = [];
    afterEach(async () => {
        await Promise.all(closers.splice(0).map((close) => close()));
    });
    async function setup(profile: 'full' | 'read-only' = 'full', categories = 'wireless:rw') {
        const api = {
            listBluetoothAdvertisingDevices: vi.fn().mockResolvedValue({ currentPage: 1, totalRows: 0, data: [] }),
            getNetknifeState: vi.fn().mockResolvedValue({ kind: 'state', aps: [] }),
            applyNetknifePlan: vi.fn().mockResolvedValue({ dryRun: true, results: [] }),
            setApLoadBalance: vi.fn().mockResolvedValue({ dryRun: true, written: false }),
            setApRadioConfig: vi.fn().mockResolvedValue({ dryRun: true, written: false }),
            getToolAccessPolicy: () => new ToolAccessPolicy(profile, categories),
        };
        const server = createServer(api as never);
        const client = new Client({ name: 'wireless-planning-test', version: '1' });
        const [ct, st] = InMemoryTransport.createLinkedPair();
        closers.push(
            () => client.close(),
            () => server.close()
        );
        await Promise.all([server.connect(st), client.connect(ct)]);
        return { api, client };
    }

    it('advertises read-only export and strict write tools that preview by default', async () => {
        const { api, client } = await setup();
        const { tools } = await client.listTools();
        expect(tools.find((tool) => tool.name === 'getNetknifeState')?.annotations?.readOnlyHint).toBe(true);
        for (const name of ['setApLoadBalance', 'setApRadioConfig', 'applyNetknifePlan']) {
            expect(tools.find((tool) => tool.name === name)).toMatchObject({
                annotations: { destructiveHint: true },
                inputSchema: { additionalProperties: false },
            });
        }
        expect((await client.callTool({ name: 'applyNetknifePlan', arguments: { plan } })).isError).toBeFalsy();
        expect(api.applyNetknifePlan).toHaveBeenCalledWith(plan, { dryRun: true, force: false, stopOnError: true });
        expect((await client.callTool({ name: 'setApLoadBalance', arguments: { apMac, band: '5g', maxClients: 40 } })).isError).toBeFalsy();
        expect(api.setApLoadBalance).toHaveBeenCalledWith(apMac, '5g', { maxClients: 40 }, undefined, true);
        expect((await client.callTool({ name: 'setApLoadBalance', arguments: { apMac, band: '5g', threshold: '-60' } })).isError).toBe(true);
        expect(api.setApLoadBalance).toHaveBeenCalledTimes(1);
        expect((await client.callTool({ name: 'setApRadioConfig', arguments: { apMac, band: '5g1', channel: 36, width: 80 } })).isError).toBeFalsy();
        expect(api.setApRadioConfig).toHaveBeenCalledWith(apMac, '5g1', { channel: 36, width: 80 }, undefined, true);
    });

    it.each([
        ['read-only', 'wireless:rw'],
        ['full', 'wireless:r'],
    ] as const)('allows export without write capability (%s / %s)', async (profile, categories) => {
        const { api, client } = await setup(profile, categories);
        const bluetooth = (await client.listTools()).tools.find((tool) => tool.name === 'listBluetoothAdvertisingDevices');
        expect(bluetooth).toMatchObject({ annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false } });
        expect((await client.callTool({ name: 'listBluetoothAdvertisingDevices', arguments: { siteId: 'site' } })).isError).toBeFalsy();
        expect(api.listBluetoothAdvertisingDevices).toHaveBeenCalledExactlyOnceWith('site', 1, 10);
        expect((await client.callTool({ name: 'getNetknifeState', arguments: { siteId: 'site' } })).isError).toBeFalsy();
        expect(api.getNetknifeState).toHaveBeenCalledWith({ siteId: 'site' });
        expect((await client.callTool({ name: 'applyNetknifePlan', arguments: { plan, dryRun: false } })).isError).toBe(true);
        expect(api.applyNetknifePlan).not.toHaveBeenCalled();
        expect((await client.listTools()).tools.map((tool) => tool.name)).not.toContain('setApLoadBalance');
    });

    it('keeps Bluetooth inventory out of unrelated scopes', async () => {
        const { api, client } = await setup('full', 'network:r');
        expect((await client.listTools()).tools.map((tool) => tool.name)).not.toContain('listBluetoothAdvertisingDevices');
        expect(api.listBluetoothAdvertisingDevices).not.toHaveBeenCalled();
    });
});
