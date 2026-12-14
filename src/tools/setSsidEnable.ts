import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';

const setSsidEnableSchema = z.object({
    siteId: z.string().min(1).optional(),
    ssidId: z.string().min(1, 'ssidId is required. Use getSsidList to get available SSID IDs.'),
    enable: z.boolean().describe('true to enable the SSID, false to disable it'),
});

export function registerSetSsidEnableTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'setSsidEnable',
        {
            description: 'Enable or disable an SSID network-wide via the internal web API. Get ssidId from getSsidList.',
            inputSchema: setSsidEnableSchema.strict(),
            annotations: {
                destructiveHint: true,
            },
        },
        wrapToolHandler('setSsidEnable', async ({ siteId, ssidId, enable }) => toToolResult(await client.setSsidEnable(ssidId, enable, siteId)))
    );
}
