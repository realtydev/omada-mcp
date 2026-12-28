import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import type { EnvironmentConfig } from '../../src/config.js';
import { createServer } from '../../src/server/common.js';
import { toolDefinition, toolDomains } from '../../src/tools/definitions.js';

const close: Array<() => Promise<void>> = [];
afterEach(async () => {
    await Promise.all(close.splice(0).map((fn) => fn()));
});
type Options = Pick<EnvironmentConfig, 'toolProfile' | 'toolCategories' | 'catalogMode'>;
async function connect(options: Options = {}, msp = false) {
    const server = createServer((msp ? { mspCustomerScope: () => ({ mspId: 'test' }) } : {}) as never, options);
    const client = new Client({ name: 'catalog-consistency', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    close.push(
        () => client.close(),
        () => server.close()
    );
    await Promise.all([server.connect(a), client.connect(b)]);
    const tools = (await client.listTools()).tools;
    const call = async (name: string, args: Record<string, unknown> = {}) => {
        const result = await client.callTool({ name, arguments: args });
        expect(result.isError, JSON.stringify(result.content).slice(0, 200)).toBeFalsy();
        const content = result.content as Array<{ text: string }>;
        expect(result.structuredContent).toEqual(JSON.parse(content[0].text));
        return result.structuredContent as Record<string, unknown>;
    };
    return { tools, client, call };
}

describe('MCP catalog consistency', () => {
    it.each([
        { options: {}, msp: false },
        { options: { toolProfile: 'read-only' }, msp: false },
        { options: { toolCategories: 'system:r,wireless:r' }, msp: false },
        { options: { toolCategories: 'all:r,wireless:rw' }, msp: false },
        { options: {}, msp: true },
    ] as const)('matches compact search, schemas and annotations to the authorized standard catalog for %j', async ({ options, msp }) => {
        const standard = await connect(options, msp);
        const { tools, client, call } = await connect({ ...options, catalogMode: 'compact' }, msp);
        expect(client.getInstructions()).toContain('searchTools');
        expect(standard.client.getInstructions()).not.toContain('searchTools');
        expect(Boolean(client.getInstructions()?.includes('customerId'))).toBe(msp);
        const writes = standard.tools.some((tool) => tool.annotations?.destructiveHint);
        expect(client.getInstructions()?.includes('dryRun:false')).toBe(writes);
        expect(tools.find((t) => t.name === 'callTool')?.annotations?.readOnlyHint).toBe(!writes);
        expect(await call('getServerCapabilities')).toMatchObject({ enabledTools: standard.tools.length, writesEnabled: writes });
        if (msp)
            expect(standard.tools.map((t) => t.name).sort()).toEqual(
                Object.values(toolDomains)
                    .flatMap((group) => Object.keys(group))
                    .sort()
            );
        const names: string[] = [];
        for (let offset = 0; offset < standard.tools.length; offset += 17) {
            const page = await call('searchTools', { detail: 'concise', offset, limit: 17 });
            expect(page.total).toBe(standard.tools.length);
            const next = offset + 17 < standard.tools.length;
            expect(page.truncated).toBe(next);
            expect(page.nextOffset).toBe(next ? offset + 17 : undefined);
            for (const item of page.tools as Array<{ name: string }>) {
                expect(item).not.toHaveProperty('description');
                expect(item).toHaveProperty('annotations.readOnlyHint');
                names.push(item.name);
            }
        }
        expect(names.sort()).toEqual(standard.tools.map((t) => t.name).sort());
        for (const tool of standard.tools) {
            const meta = toolDefinition(tool.name);
            expect(meta, tool.name).toBeDefined();
            const write = meta?.access === 'mixed' ? writes : meta?.access === 'write';
            expect(tool.annotations).toMatchObject({ readOnlyHint: !write, destructiveHint: write });
            if (write) expect(tool.inputSchema.properties).toHaveProperty('dryRun');
            const found = await call('searchTools', { query: tool.name, limit: 1 });
            expect(found.tools).toEqual([{ name: tool.name, description: tool.description, annotations: tool.annotations }]);
            const described = await call('describeTool', { name: tool.name });
            expect(described.inputSchema).toEqual(tool.inputSchema);
            expect(described.outputSchema).toEqual(tool.outputSchema);
            expect(described.annotations).toEqual(tool.annotations);
        }
        expect(await call('callTool', { name: 'getServerInfo' })).toEqual(await standard.call('getServerInfo'));
    });
    it('ranks real tasks ahead of incidental mentions and rejects malformed pages', async () => {
        const { client, call } = await connect({ catalogMode: 'compact' });
        for (const [query, name] of Object.entries({
            'slow Wi-Fi': 'diagnoseWifi',
            'guest network': 'getSsidList',
            'access point radios': 'getApRadios',
            'wireless security': 'diagnoseSecurity',
            'restart device': 'rebootDevice',
            'POE budget': 'getSiteDashboard',
            getclient: 'getClient',
            'slow internet': 'diagnoseWan',
            'port forwarding rules': 'getPortForwardingStatus',
            'update port forwarding rule': 'updatePortForward',
            'create firewall rule': 'createFirewallAcl',
            'wireguard vpn': 'executeApiOperation',
            'intrusion detection': 'getIpsSetting',
        })) {
            const page = await call('searchTools', { query, limit: 1 });
            expect(page.tools, query).toMatchObject([{ name }]);
        }
        for (const args of [{ offset: -1 }, { offset: 1.2 }, { limit: 51 }, { detail: 'tiny' }]) {
            expect((await client.callTool({ name: 'searchTools', arguments: args })).isError).toBe(true);
        }
        expect(await call('searchTools', { offset: 999 })).toMatchObject({ tools: [], truncated: false });
    });
    it('never substitutes a generic tool for a disabled name or dispatches a phrase', async () => {
        const { client, call } = await connect({ catalogMode: 'compact', toolProfile: 'read-only', toolCategories: 'system:r,wireless:r' });
        expect(client.getInstructions()).toContain('read-only');
        for (const name of ['getClient', 'rebootDevice', 'restart device', 'listMspCustomers']) {
            expect(await call('searchTools', { query: name })).toMatchObject({ tools: [] });
            expect((await client.callTool({ name: 'describeTool', arguments: { name } })).isError).toBe(true);
            expect((await client.callTool({ name: 'callTool', arguments: { name } })).isError).toBe(true);
        }
        expect((await client.callTool({ name: 'callTool', arguments: { name: 'slow wifi' } })).isError).toBe(true);
    });
});
