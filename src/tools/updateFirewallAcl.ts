import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';

const updateFirewallAclSchema = z.object({
    siteId: z.string().min(1).optional(),
    aclId: z.string().min(1, 'aclId is required'),
    rule: z.record(z.string(), z.unknown()).describe('Complete rule from listFirewallAcls with your edits.'),
});

export function registerUpdateFirewallAclTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'updateFirewallAcl',
        {
            description: 'Replace a firewall ACL rule in place by ID. Get its ID and current settings from listFirewallAcls.',
            inputSchema: updateFirewallAclSchema.strict(),
            annotations: {
                destructiveHint: true,
            },
        },
        wrapToolHandler('updateFirewallAcl', async ({ siteId, aclId, rule }) => toToolResult(await client.updateFirewallAcl(aclId, rule, siteId)))
    );
}
