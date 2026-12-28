import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';
import { createPaginationSchema } from '../utils/pagination-schema.js';

const portForwardingSchema = z.object({
    type: z.enum(['User', 'UPnP']).describe('User for manual rules, UPnP for automatic rules'),
    siteId: z.string().min(1),
    ...createPaginationSchema(10),
});

export function registerGetPortForwardingStatusTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'getPortForwardingStatus',
        {
            description: 'Get port forwarding status and rules by page. Query User and UPnP separately.',
            inputSchema: portForwardingSchema.shape,
        },
        wrapToolHandler('getPortForwardingStatus', async ({ type, siteId, page = 1, pageSize = 10 }) =>
            toToolResult(await client.getPortForwardingStatus(type, siteId, page, pageSize))
        )
    );
}
