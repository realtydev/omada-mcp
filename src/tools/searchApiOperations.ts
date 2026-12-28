import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { DiscoveryPolicy } from '../omadaClient/discovery.js';
import type { OmadaClient } from '../omadaClient/index.js';
import { structuredResult, wrapToolHandler } from '../server/common.js';
import { operationSearchOutput } from './outputSchemas.js';

const searchApiOperationsSchema = z
    .object({
        query: z.string().trim().min(1).max(256).optional().describe('Keywords, e.g. VPN peers'),
        tag: z.string().trim().min(1).max(128).optional().describe('API category'),
        method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).optional(),
        offset: z.number().int().nonnegative().optional().describe('Resume with nextOffset'),
        detail: z.enum(['full', 'concise']).optional().describe('Concise omits tags and summaries but retains flags'),
        limit: z.number().int().min(1).max(50).optional(),
    })
    .strict();

export function registerSearchApiOperationsTool(server: McpServer, client: OmadaClient, options: DiscoveryPolicy = {}): void {
    const readOnly = options.readOnly === true;
    server.registerTool(
        'searchApiOperations',
        {
            description:
                'Search Open API by keyword, category or method, or browse without filters. Check the cached, bundled or live source and call describeApiOperation before use. Verify device support separately.',
            outputSchema: operationSearchOutput,
            inputSchema: searchApiOperationsSchema,
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
        },
        wrapToolHandler('searchApiOperations', async (args) => structuredResult(await client.searchApiOperations(args, { ...options, readOnly })))
    );
}
