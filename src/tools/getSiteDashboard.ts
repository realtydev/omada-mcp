import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';

const dashboardSchema = z
    .object({
        siteId: z.string().min(1).optional(),
        includePoePorts: z.boolean().optional().describe('Add port details and switch power headroom'),
        start: z.number().int().nonnegative().optional().describe('Epoch seconds, default 1h before end. Max window 24h.'),
        end: z.number().int().nonnegative().optional().describe('Epoch seconds, default now. No future dates.'),
    })
    .strict();

export function registerGetSiteDashboardTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'getSiteDashboard',
        {
            description:
                'Summarize Wi-Fi traffic (KB), retry/drop averages, device traffic (MB), switch traffic (bytes) and PoE (W). Up to 50 devices per list.',
            inputSchema: dashboardSchema,
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
        },
        wrapToolHandler('getSiteDashboard', async (options) => toToolResult(await client.getSiteDashboard(options)))
    );
}
