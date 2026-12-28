import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { OmadaClient } from '../omadaClient/index.js';
import { portForwardRuleSchema } from '../omadaClient/network.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';

const createPortForwardSchema = z.object({
    siteId: z.string().min(1).optional(),
    rule: portForwardRuleSchema.describe(
        'Example: { name, status, dMZ: false, externalPort: "59999", forwardIp: "192.0.2.1", forwardPort: "59999", ' +
            'protocol: 1, from: 0, interfaceWanPortId: ["<wan-port-id>"], virtualWanId: [], featureDescription: [] }. ' +
            'protocol: 0 = All, 1 = TCP, 2 = UDP. See getInternetInfo.wanPortSettings for WAN port IDs.'
    ),
});

export function registerCreatePortForwardTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'createPortForward',
        {
            description:
                'Create a port forwarding rule. See getPortForwardingStatus({siteId, type: "User"}) for examples. Returns rule and ruleId only after verification.',
            inputSchema: createPortForwardSchema.strict(),
            annotations: {
                destructiveHint: true,
            },
        },
        wrapToolHandler('createPortForward', async ({ siteId, rule }) => toToolResult(await client.createPortForward(rule, siteId)))
    );
}
