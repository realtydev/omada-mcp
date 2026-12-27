import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import type { OmadaClient } from '../omadaClient/index.js';
import { deviceIdSchema, toToolResult, wrapToolHandler } from '../server/common.js';

export function registerGetDeviceTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'getDevice',
        {
            description:
                'Fetch detailed information for a specific Omada device. publicIp can be a LAN address; use getGatewayWanStatus for the WAN IP.',
            inputSchema: deviceIdSchema.shape,
        },
        wrapToolHandler('getDevice', async ({ deviceId, siteId }) => toToolResult(await client.getDevice(deviceId, siteId)))
    );
}
