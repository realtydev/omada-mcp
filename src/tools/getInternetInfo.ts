import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import type { OmadaClient } from '../omadaClient/index.js';
import { siteInputSchema, toToolResult, wrapToolHandler } from '../server/common.js';

export function registerGetInternetInfoTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'getInternetInfo',
        {
            description: 'Get site WAN settings and internet connectivity details.',
            inputSchema: siteInputSchema.shape,
        },
        wrapToolHandler('getInternetInfo', async ({ siteId }) => toToolResult(await client.getInternetInfo(siteId)))
    );
}
