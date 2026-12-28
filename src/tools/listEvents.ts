import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';
import { createPaginationSchema } from '../utils/pagination-schema.js';

const listEventsSchema = z.object({
    siteId: z.string().min(1).optional(),
    ...createPaginationSchema(),
    timeStart: z.number().int().optional().describe('Epoch ms, default 7 days before timeEnd'),
    timeEnd: z.number().int().optional().describe('Epoch ms, default now'),
    module: z.enum(['System', 'Device', 'Client']).optional(),
    keyPrefix: z.string().min(1).optional().describe('Include keys starting with this prefix, e.g. DEV_ for device events'),
    excludeKeyPrefix: z.string().min(1).optional().describe('Skip keys starting with this prefix, e.g. OSG_ for gateway events'),
});

export function registerListEventsTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'listEvents',
        {
            description:
                'List system, device and client events, alerts and warnings by module. Key prefix filters scan pages locally and can be slow. scanTruncated signals the page cap. For missing client events on 6.x try getClientTimeline.',
            inputSchema: listEventsSchema.shape,
        },
        wrapToolHandler('listEvents', async ({ siteId, page, pageSize, timeStart, timeEnd, module, keyPrefix, excludeKeyPrefix }) =>
            toToolResult(await client.listEvents(siteId, page, pageSize, timeStart, timeEnd, module, keyPrefix, excludeKeyPrefix))
        )
    );
}
