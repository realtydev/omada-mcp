import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';

const updateWanPortSettingSchema = z.object({
    siteId: z.string().min(1).optional(),
    portSetting: z
        .record(z.string(), z.unknown())
        .describe(
            'Use the write format. Convert getInternetInfo fields to portUuid, proto and ipv4Dhcp.unicast ("on"/"off"). ' +
                'Use a string MAC method and 0/1 for IPv6 enable. Omit all inactive protocol objects. ' +
                'Minimal example enabling unicast DHCP on a port: {"portDesc":"","portUuid":"<id>",' +
                '"wanPortMacSetting":{"portUuid":"<id>","method":"recover"},' +
                '"wanPortIpv4Setting":{"proto":"dhcp","ipv4Dhcp":{"unicast":"on","mtu":1500,"dhcpOptions":[]},' +
                '"vlanId":0,"qosTagEnable":false,"portDesc":"","portUuid":"<id>","supportQosTagEnable":true,' +
                '"supportInternetVlan":true},"wanPortIpv6Setting":{"enable":0,"portUuid":"<id>"}}'
        ),
});

export function registerUpdateWanPortSettingTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'updateWanPortSetting',
        {
            description: 'Change gateway WAN IPv4, IPv6 or MAC settings. Use setGatewayWanConnect to connect or disconnect.',
            inputSchema: updateWanPortSettingSchema.strict(),
            annotations: {
                destructiveHint: true,
            },
        },
        wrapToolHandler('updateWanPortSetting', async ({ siteId, portSetting }) =>
            toToolResult(await client.updateWanPortSetting(portSetting, siteId))
        )
    );
}
