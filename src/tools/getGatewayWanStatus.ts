import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';

const getGatewayWanStatusSchema = z.object({
    siteId: z.string().min(1).optional(),
    gatewayMac: z.string().min(1, 'gatewayMac is required'),
});

export function registerGetGatewayWanStatusTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'getGatewayWanStatus',
        {
            description:
                'Get live WAN port status: link, internet, IPv4, gateway, DNS, latency and loss. WAN IPs can be private behind another router. Pass port to setGatewayWanConnect.',
            inputSchema: getGatewayWanStatusSchema.shape,
        },
        wrapToolHandler('getGatewayWanStatus', async ({ gatewayMac, siteId }) => toToolResult(await client.getGatewayWanStatus(gatewayMac, siteId)))
    );
}
