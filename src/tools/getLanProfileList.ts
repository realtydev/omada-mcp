import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import type { OmadaClient } from '../omadaClient/index.js';
import { siteInputSchema, toToolResult, wrapToolHandler } from '../server/common.js';

export function registerGetLanProfileListTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'getLanProfileList',
        {
            description: 'List site LAN profiles for switch ports.',
            inputSchema: siteInputSchema.shape,
        },
        wrapToolHandler('getLanProfileList', async ({ siteId }) => toToolResult(await client.getLanProfileList(siteId)))
    );
}
