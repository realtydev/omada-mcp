import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';

export function registerGetSwitchPortOverviewTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'getSwitchPortOverview',
        {
            description:
                'Check managed switch port coverage, settings and live telemetry. Non-PoE switches may need web credentials. Excludes gateway ports and flags missing data.',
            inputSchema: z.object({ switchMac: z.string().min(1).optional(), siteId: z.string().min(1).optional() }).strict(),
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
        },
        wrapToolHandler('getSwitchPortOverview', async ({ switchMac, siteId }) => toToolResult(await client.getSwitchPortOverview(switchMac, siteId)))
    );
}
