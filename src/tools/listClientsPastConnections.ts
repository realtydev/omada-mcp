import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';
import { createPaginationSchema } from '../utils/pagination-schema.js';

const clientsPastConnectionsInputSchema = z.object({
    siteId: z.string().optional(),
    ...createPaginationSchema(50),
    sortLastSeen: z.enum(['asc', 'desc']).optional(),
    timeStart: z.number().int().optional().describe('Epoch milliseconds'),
    timeEnd: z.number().int().optional().describe('Epoch milliseconds'),
    guest: z.boolean().optional(),
    searchKey: z.string().optional().describe('Fuzzy name, MAC or SSID'),
});

export function registerListClientsPastConnectionsTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'listClientsPastConnections',
        {
            description: 'Search past client connections by name, MAC or SSID. Returns timestamps, traffic, duration and device details.',
            inputSchema: clientsPastConnectionsInputSchema.shape,
        },
        wrapToolHandler('listClientsPastConnections', async (args) =>
            toToolResult(
                await client.listClientsPastConnections({
                    siteId: args.siteId,
                    page: args.page,
                    pageSize: args.pageSize,
                    sortLastSeen: args.sortLastSeen,
                    timeStart: args.timeStart,
                    timeEnd: args.timeEnd,
                    guest: args.guest,
                    searchKey: args.searchKey,
                })
            )
        )
    );
}
