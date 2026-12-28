import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import type { OmadaClient } from '../omadaClient/index.js';
import { siteInputSchema, toToolResult, wrapToolHandler } from '../server/common.js';

export function registerGetWlanGroupListTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'getWlanGroupList',
        {
            description: 'List site WLAN groups. Pass wlanId to getSsidList for wireless networks.',
            inputSchema: siteInputSchema.shape,
        },
        wrapToolHandler('getWlanGroupList', async ({ siteId }) => toToolResult(await client.getWlanGroupList(siteId)))
    );
}
