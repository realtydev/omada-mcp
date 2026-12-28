import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import type { OmadaClient } from '../omadaClient/index.js';
import { siteInputSchema, toToolResult, wrapToolHandler } from '../server/common.js';

export function registerGetLanNetworkListTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'getLanNetworkList',
        {
            description: 'List site LAN networks with VLANs, IP ranges and DHCP settings.',
            inputSchema: siteInputSchema.shape,
        },
        wrapToolHandler('getLanNetworkList', async ({ siteId }) => toToolResult(await client.getLanNetworkList(siteId)))
    );
}
