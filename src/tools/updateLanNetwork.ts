import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';
import { dhcpSettingsSchema } from './lanNetworkSchemas.js';

const updateLanNetworkSchema = z.object({
    siteId: z.string().min(1).optional(),
    networkId: z.string().min(1, 'networkId is required'),
    name: z.string().min(1, 'Network name is required'),
    vlan: z.number().int().describe('VLAN ID'),
    gatewaySubnet: z.string().min(1).describe('Gateway CIDR, e.g. 192.0.2.1/24'),
    purpose: z.number().int().describe('1 = interface'),
    igmpSnoopEnable: z.boolean(),
    interfaceIds: z
        .array(z.string())
        .min(1)
        .describe('Gateway LAN port IDs this network is bound to. Use the existing value from getLanNetworkList to leave unchanged.'),
    dhcpSettingsVO: dhcpSettingsSchema,
});

export function registerUpdateLanNetworkTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'updateLanNetwork',
        {
            description: 'Update an existing LAN network configuration including VLAN, gateway/subnet, and DHCP settings.',
            inputSchema: updateLanNetworkSchema.strict(),
            annotations: {
                destructiveHint: true,
            },
        },
        wrapToolHandler('updateLanNetwork', async ({ siteId, networkId, ...data }) =>
            toToolResult(await client.updateLanNetwork(networkId, data, siteId))
        )
    );
}
