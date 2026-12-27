import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import type { OmadaClient } from '../omadaClient/index.js';
import { siteInputSchema, toToolResult, wrapToolHandler } from '../server/common.js';

export function registerListDevicesTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'listDevices',
        {
            description: 'List site devices. publicIp can be a LAN address. Use getGatewayWanStatus for WAN IPs.',
            inputSchema: siteInputSchema.shape,
        },
        wrapToolHandler('listDevices', async ({ siteId }) => toToolResult(await client.listDevices(siteId)))
    );
}
