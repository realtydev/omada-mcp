import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';

const clientActivityInputSchema = z.object({
    siteId: z.string().optional(),
    start: z.number().int().optional().describe('Epoch seconds'),
    end: z.number().int().optional().describe('Epoch seconds'),
});

export function registerListClientsActivityTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'listClientsActivity',
        {
            description: 'Read dashboard statistics for new, active and disconnected clients over time, both wireless (EAP) and wired (switch).',
            inputSchema: clientActivityInputSchema.shape,
        },
        wrapToolHandler('listClientsActivity', async ({ siteId, start, end }) =>
            toToolResult(await client.listClientsActivity({ siteId, start, end }))
        )
    );
}
