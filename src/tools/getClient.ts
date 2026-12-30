import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import type { OmadaClient } from '../omadaClient/index.js';
import { clientIdSchema, toToolResult, wrapToolHandler } from '../server/common.js';

export function registerGetClientTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'getClient',
        {
            description:
                'Read client details, including DHCP, rate limits and AP lock settings when available. Use a MAC address for online or known offline clients. For connected clients use ID, IP or an exact name or hostname.',
            inputSchema: clientIdSchema.shape,
        },
        wrapToolHandler('getClient', async ({ clientId, siteId }) => {
            const detail = await client.getClient(clientId, siteId);
            if (!detail) throw new Error('Client not found on this site. Check the MAC address or use listClients to find a connected client.');
            return toToolResult(detail);
        })
    );
}
