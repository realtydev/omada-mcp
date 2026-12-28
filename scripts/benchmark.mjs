// Repeatable SDK comparison. Uses the same synthetic data in both catalogs.
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { demoController } from '../dist/runtime/demo.js';
import { createServer } from '../dist/server/common.js';
import { initLogger } from '../dist/utils/logger.js';

initLogger('silent');
const size = (value) => Buffer.byteLength(JSON.stringify(value));
// SDK tools/list payloads in v1.0.0 were 176043, 85428 and 4103 bytes respectively.
// Leave room for small additions while flagging large schemas or repeated guidance in CI.
for (const [toolProfile, catalogMode, budget] of [
    ['full', 'standard', 150_000],
    ['read-only', 'standard', 78_000],
    ['read-only', 'compact', 4_000],
]) {
    const demo = demoController();
    const inventory = await demo.client.listClients();
    demo.client.listClients = () =>
        Promise.resolve(Array.from({ length: 1000 }, (_, i) => ({ ...inventory[i % inventory.length], name: 'Example client ' + i })));
    const server = createServer(demo.client, { catalogMode, toolProfile });
    const client = new Client({ name: 'local-performance', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const call = async (name, args = {}) => {
        const response = await client.callTool(
            catalogMode === 'compact' ? { name: 'callTool', arguments: { name, arguments: args } } : { name, arguments: args }
        );
        assert.ok(!response.isError);
        return response;
    };
    try {
        const start = performance.now();
        await Promise.all([client.connect(a), server.connect(b)]);
        const catalog = await client.listTools();
        const catalogBytes = size(catalog);
        assert.ok(catalogBytes <= budget, `${toolProfile} ${catalogMode} tools/list is ${catalogBytes} bytes (budget ${budget})`);
        const readyMs = Math.round(performance.now() - start);
        const fullBytes = size(await call('diagnoseNetwork'));
        const summaryBytes = size(await call('diagnoseNetwork', { detail: 'summary' }));
        const inventoryBytes = size(await call('listClients'));
        const times = [];
        let pageBytes;
        for (let i = 0; i < 25; i++) {
            const start = performance.now();
            const page = await call('listClients', { maxResults: 25, offset: 25 * i, fields: ['name', 'rssi'], maxBytes: 4096 });
            times.push(performance.now() - start);
            pageBytes = size(page);
            assert.ok(pageBytes <= 4096);
            assert.equal(JSON.parse(page.content[0].text).data[0].name, 'Example client ' + 25 * i);
        }
        assert.ok(summaryBytes < fullBytes && pageBytes < inventoryBytes);
        console.log({
            toolProfile,
            catalogMode,
            tools: catalog.tools.length,
            catalogBytes,
            remainingBytes: budget - catalogBytes,
            readyMs,
            fullBytes,
            summaryBytes,
            inventoryBytes,
            pageBytes,
            medianPageMs: Number(times.sort((a, b) => a - b)[12].toFixed(2)),
        });
    } finally {
        await client.close();
        await server.close();
    }
}
