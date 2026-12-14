import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { loadConfigFromEnv } from '../../src/config.js';
import { controllerRequest } from '../../src/omadaClient/transport.js';
import { createServer } from '../../src/server/common.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
    await Promise.all(cleanup.splice(0).map((fn) => fn()));
});
async function session(compact: boolean, options: Parameters<typeof createServer>[1] = {}, custom = {}) {
    const api = {
        listClients: vi.fn().mockResolvedValue(Array.from({ length: 20 }, (_, id) => ({ id, mac: 'AA-BB-CC-DD-EE-FF', name: 'Café'.repeat(12) }))),
        diagnoseNetwork: vi.fn().mockResolvedValue({
            summary: { clients: 20 },
            collectionComplete: false,
            sections: { wan: { status: 'partial', data: [1] }, wifi: { status: 'ok', data: [2] }, alerts: { status: 'unavailable' } },
        }),
        ...custom,
    };
    const server = createServer(api as never, { ...options, catalogMode: compact ? 'compact' : 'standard' });
    const client = new Client({ name: 'guided', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    cleanup.push(
        () => client.close(),
        () => server.close()
    );
    await Promise.all([client.connect(a), server.connect(b)]);
    const call = async (name: string, args = {}, options = {}) => {
        const result = await client.callTool(
            compact ? { name: 'callTool', arguments: { name, arguments: args } } : { name, arguments: args },
            undefined,
            options
        );
        expect(result.isError).toBeFalsy();
        return { json: JSON.parse((result.content as { text: string }[])[0].text), size: Buffer.byteLength(JSON.stringify(result)) };
    };
    return { client, call, api };
}
it.each([true, false])('serves seven guided workflows and safe paged output in compact=%s', async (compact) => {
    const { client, call, api } = await session(compact);
    const { prompts } = await client.listPrompts();
    expect(prompts).toHaveLength(7);
    for (const { name } of prompts) {
        const result = await client.getPrompt({ name, arguments: { target: 'Upstairs' } });
        const text = JSON.stringify(result.messages);
        expect(text).toContain('Upstairs');
        expect(text).toContain('confidence');
        expect(text.includes('callTool')).toBe(compact);
    }
    expect((await call('listClients')).json).toHaveLength(20);
    const page = await call('listClients', { maxResults: 2, offset: 5, fields: ['id'] });
    expect(page.json).toMatchObject({ data: [{ id: 5 }, { id: 6 }], pages: { items: { total: 20, nextOffset: 7 } }, truncated: true });
    expect(api.listClients).toHaveBeenCalledWith(undefined);
    const bounded = await call('listClients', { maxBytes: 512 });
    expect(bounded.size).toBeLessThanOrEqual(512);
    expect(bounded.json.truncated).toBe(true);
    const progress = vi.fn();
    const summary = await call('diagnoseNetwork', { detail: 'summary', include: ['wan', 'wifi'] }, { onprogress: progress });
    expect(api.diagnoseNetwork.mock.calls[0][0]).not.toHaveProperty('detail');
    expect(summary.json.data).toEqual({
        summary: { clients: 20 },
        collectionComplete: false,
        sections: { wan: { status: 'partial' }, wifi: { status: 'ok' } },
    });
    expect(summary.json.omitted).toContain('sections.alerts');
    expect(progress.mock.calls.map(([p]) => p.progress)).toEqual([1, 2]);
});
it('limits prompts by actual access and enforces configured ceilings', async () => {
    const { client, call } = await session(false, { toolCategories: 'clients:r,wireless:r', responseMaxBytes: 512 });
    expect((await client.listPrompts()).prompts.map((p) => p.name)).toEqual(['slow-wifi', 'configuration-review']);
    expect((await call('listClients', { maxBytes: 100000 })).size).toBeLessThanOrEqual(512);
    expect(() => loadConfigFromEnv({ MCP_RESPONSE_MAX_BYTES: '0' })).toThrow();
});
it('propagates SDK cancellation through to an in-flight diagnostic controller read', async () => {
    const abort = new AbortController();
    const entered = Promise.withResolvers<void>();
    const aborted = vi.fn();
    const http = axios.create({
        adapter: (config) =>
            new Promise((_, reject) => {
                config.signal?.addEventListener?.('abort', () => {
                    aborted();
                    reject(new Error('cancelled'));
                });
                entered.resolve();
            }),
    });
    const { call } = await session(true, {}, { listClients: () => controllerRequest(http, { method: 'GET', url: '/clients' }) });
    const pending = call('listClients', {}, { signal: abort.signal });
    await entered.promise;
    abort.abort();
    await expect(pending).rejects.toThrow();
    await vi.waitFor(() => expect(aborted).toHaveBeenCalledOnce());
});
