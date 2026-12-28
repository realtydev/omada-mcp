import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';

const ssidListSchema = z.object({
    wlanId: z.string().min(1, 'wlanId is required. Use getWlanGroupList to get available WLAN group IDs.'),
    siteId: z.string().min(1).optional(),
});

export function registerGetSsidListTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'getSsidList',
        {
            description: 'List SSIDs (wireless networks) in a WLAN group. Get wlanId from getWlanGroupList and pass ssidId to getSsidDetail.',
            inputSchema: ssidListSchema.shape,
        },
        wrapToolHandler('getSsidList', async ({ wlanId, siteId }) => toToolResult(await client.getSsidList(wlanId, siteId)))
    );
}
