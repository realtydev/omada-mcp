import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';
import { annotations, windowInput } from './reportSchemas.js';

export function registerNetworkReport(server: McpServer, client: OmadaClient) {
    server.registerTool(
        'getNetworkReport',
        {
            description: 'List report tabs or read cards by tab ID or exact name.',
            inputSchema: windowInput.extend({
                tab: z.string().trim().min(1).max(128).optional(),
                topK: z.union([z.literal(5), z.literal(10), z.literal(20)]).default(5),
            }),
            annotations,
        },
        wrapToolHandler('getNetworkReport', async (args) => toToolResult(await client.getNetworkReport(args)))
    );
}
