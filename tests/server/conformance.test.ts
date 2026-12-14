import { once } from 'node:events';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfigFromEnv } from '../../src/config.js';
import { PACKAGE_VERSION } from '../../src/generated/buildInfo.js';
import { createHttpEndpoint } from '../../src/server/http.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
    for (const close of cleanup.splice(0).reverse()) await close();
});

// An ephemeral test socket exercises the production handler without a controller or a persistent service.
async function endpoint(stateful: boolean, compact: boolean, transport = 'stream') {
    const config = loadConfigFromEnv({
        OMADA_BASE_URL: 'https://controller.example.com',
        OMADA_OMADAC_ID: 'test',
        OMADA_CLIENT_ID: 'id',
        OMADA_CLIENT_SECRET: 'secret',
        MCP_SERVER_USE_HTTP: 'true',
        MCP_HTTP_TRANSPORT: transport,
        MCP_SERVER_STATEFUL: String(stateful),
        MCP_CATALOG_MODE: compact ? 'compact' : 'standard',
        MCP_TOOL_PROFILE: 'read-only',
    });
    const { httpServer, closeSessions, endpointPath } = createHttpEndpoint({} as never, config);
    cleanup.push(async () => {
        await closeSessions();
        const closed = once(httpServer, 'close');
        httpServer.close();
        httpServer.closeAllConnections();
        await closed;
    });
    httpServer.listen(0, '127.0.0.1');
    await once(httpServer, 'listening');
    const address = httpServer.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP test fixture');
    return new URL(`http://127.0.0.1:${address.port}${endpointPath}`);
}
const headers = { accept: 'application/json, text/event-stream', 'content-type': 'application/json' };
describe('MCP Streamable HTTP conformance', () => {
    it.each(['2025-03-26', '2025-06-18', '2025-11-25', 'unknown'])('negotiates %s with a JSON-RPC client', async (protocolVersion) => {
        const url = await endpoint(true, false);
        const response = await fetch(url, {
            method: 'POST',
            headers,
            body: JSON.stringify({
                jsonrpc: '2.0',
                id: 17,
                method: 'initialize',
                params: {
                    protocolVersion,
                    capabilities: {},
                    clientInfo: { name: 'wire', version: '1' },
                },
            }),
        });
        expect(response.status).toBe(200);
        expect(response.headers.get('mcp-session-id')).toBeTruthy();
        const body = await response.text();
        const event = body.split('\n').find((line) => line.startsWith('data:'));
        expect(response.headers.get('content-type')).toContain('text/event-stream');
        expect(JSON.parse(event?.slice(5) ?? '')).toMatchObject({
            jsonrpc: '2.0',
            id: 17,
            result: {
                protocolVersion: protocolVersion === 'unknown' ? LATEST_PROTOCOL_VERSION : protocolVersion,
                capabilities: { tools: expect.any(Object) },
                serverInfo: { name: 'omada-mcp', version: PACKAGE_VERSION },
            },
        });
    });
    it.each([
        { stateful: true, compact: false },
        { stateful: false, compact: false },
        { stateful: true, compact: true },
        { stateful: false, compact: true },
    ])('runs SDK sessions with stateful=$stateful and compact=$compact', async ({ stateful, compact }) => {
        const url = await endpoint(stateful, compact);
        const client = new Client({ name: 'http-check', version: '1' });
        cleanup.push(() => client.close());
        const transport = new StreamableHTTPClientTransport(url);
        await client.connect(transport, { timeout: 3000 });
        expect(Boolean(transport.sessionId)).toBe(stateful);
        expect(client.getInstructions()).toContain('read-only');
        expect(client.getServerCapabilities()?.tools).toBeDefined();
        await client.ping();
        const { tools } = await client.listTools();
        expect(tools.every((t) => t.annotations?.readOnlyHint)).toBe(true);
        expect(tools.map((t) => t.name)).toContain(compact ? 'callTool' : 'getServerInfo');
        const call = (name: string, args: Record<string, unknown> = {}) =>
            client.callTool(compact ? { name: 'callTool', arguments: { name, arguments: args } } : { name, arguments: args });
        const info = await call('getServerInfo');
        expect(info.structuredContent).toMatchObject({ packageVersion: PACKAGE_VERSION });
        expect((await call('getServerInfo', { unexpected: true })).isError).toBe(true);
        expect((await call('rebootDevice')).isError).toBe(true);
        if (transport.sessionId) {
            const session = transport.sessionId;
            await transport.terminateSession();
            const expired = await fetch(url, {
                method: 'POST',
                headers: { ...headers, 'mcp-session-id': session },
                body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }),
            });
            expect(expired.status).toBe(404);
            await expired.text();
        }
    });
});

it('supports the legacy SSE SDK transport with a separate message endpoint', async () => {
    const url = await endpoint(true, true, 'sse');
    const client = new Client({ name: 'sse-check', version: '1' });
    cleanup.push(() => client.close());
    await client.connect(new SSEClientTransport(url), { timeout: 3000 });
    await client.ping();
    expect((await client.listTools()).tools).toHaveLength(4);
    const info = await client.callTool({ name: 'callTool', arguments: { name: 'getServerInfo' } });
    expect(info.structuredContent).toMatchObject({ packageVersion: PACKAGE_VERSION });
});
