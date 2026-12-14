import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { apMacSchema } from '../omadaClient/apSsidOverride.js';
import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';

export function registerGetApSsidOverridesTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'getApSsidOverrides',
        {
            description:
                'Inspect AP SSID overrides and inherited VLANs. Use vlan.effective for resolved tagging. Web credentials can fill gaps in public data. Passwords stay redacted.',
            inputSchema: z.object({ apMac: apMacSchema, siteId: z.string().min(1).optional() }).strict(),
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
        },
        wrapToolHandler('getApSsidOverrides', async ({ apMac, siteId }) => toToolResult(await client.getApSsidOverrides(apMac, siteId)))
    );
}
