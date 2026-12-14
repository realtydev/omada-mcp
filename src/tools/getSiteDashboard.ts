import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';

const dashboardSchema = z
    .object({
        siteId: z.string().min(1).optional(),
        includePoePorts: z.boolean().optional().describe('Include bounded per-port PoE evidence and switch power headroom; omitted by default.'),
        start: z
            .number()
            .int()
            .nonnegative()
            .optional()
            .describe('Window start, epoch seconds; defaults to one hour before end. Maximum window: 24 hours.'),
        end: z.number().int().nonnegative().optional().describe('Window end, epoch seconds; defaults to now. Future windows are rejected.'),
    })
    .strict();

export function registerGetSiteDashboardTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'getSiteDashboard',
        {
            description:
                'Summarize Wi-Fi traffic (KB), retry/drop averages, device traffic (MB), switch traffic (bytes) and PoE (W). Up to 50 devices per list. Set includePoePorts for port details.',
            inputSchema: dashboardSchema,
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
        },
        wrapToolHandler('getSiteDashboard', async (options) => toToolResult(await client.getSiteDashboard(options)))
    );
}
