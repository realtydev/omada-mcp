import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';

const listSwitchPortNetworksSchema = z.object({
    siteId: z.string().min(1).optional(),
    switchMac: z.string().min(1, 'switchMac is required'),
});

export function registerListSwitchPortNetworksTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'listSwitchPortNetworks',
        {
            description:
                'List VLAN membership on switch ports and link aggregation groups (LAGs), including native, tagged and untagged membership for each network.',
            inputSchema: listSwitchPortNetworksSchema.shape,
        },
        wrapToolHandler('listSwitchPortNetworks', async ({ switchMac, siteId }) =>
            toToolResult(await client.listSwitchPortNetworks(switchMac, siteId))
        )
    );
}
