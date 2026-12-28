import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';
import { createPaginationSchema } from '../utils/pagination-schema.js';

const listAlertsSchema = z.object({
    siteId: z.string().min(1).optional(),
    ...createPaginationSchema(),
    timeStart: z.number().int().optional().describe('Epoch ms, default 7 days before timeEnd'),
    timeEnd: z.number().int().optional().describe('Epoch ms, default now'),
    module: z.enum(['System', 'Device', 'Client']).optional(),
    resolved: z.boolean().optional().describe('Omit for both states'),
});

export function registerListAlertsTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'listAlerts',
        {
            description: 'List site alerts by module (System, Device, Client) and resolved state, including device disconnects.',
            inputSchema: listAlertsSchema.shape,
        },
        wrapToolHandler('listAlerts', async ({ siteId, page, pageSize, timeStart, timeEnd, module, resolved }) =>
            toToolResult(await client.listAlerts(siteId, page, pageSize, timeStart, timeEnd, module, resolved))
        )
    );
}
