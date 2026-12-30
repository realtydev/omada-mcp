import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import type { OmadaClient } from '../omadaClient/index.js';
import { deviceIdSchema, toToolResult, wrapToolHandler } from '../server/common.js';

export function registerGetDeviceTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'getDevice',
        {
            description: 'Get device details by ID, MAC, IP or exact name. publicIp can be a LAN address. Use getGatewayWanStatus for WAN IPs.',
            inputSchema: deviceIdSchema.shape,
        },
        wrapToolHandler('getDevice', async ({ deviceId, siteId }) => toToolResult(await client.getDevice(deviceId, siteId)))
    );
}
