import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { OmadaClient } from '../omadaClient/index.js';
import { portForwardRuleSchema } from '../omadaClient/network.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';

const updatePortForwardSchema = z.object({
    siteId: z.string().min(1).optional(),
    ruleId: z.string().min(1, 'ruleId is required'),
    rule: portForwardRuleSchema.describe('Same format as createPortForward.'),
});

export function registerUpdatePortForwardTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'updatePortForward',
        {
            description: 'Update a port forwarding rule by ID. See getPortForwardingStatus({siteId, type: "User"}) for examples.',
            inputSchema: updatePortForwardSchema.strict(),
            annotations: {
                destructiveHint: true,
            },
        },
        wrapToolHandler('updatePortForward', async ({ siteId, ruleId, rule }) => toToolResult(await client.updatePortForward(ruleId, rule, siteId)))
    );
}
