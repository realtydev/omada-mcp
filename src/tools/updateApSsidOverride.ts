import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { apMacSchema, apSsidOverrideUpdateSchema, ssidEntryIdSchema } from '../omadaClient/apSsidOverride.js';
import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';

export function registerUpdateApSsidOverrideTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'updateApSsidOverride',
        {
            description:
                'Edit one AP SSID override. May disconnect clients. Requires web access to preserve sibling overrides. Redacts secrets, rejects drift and verifies changes.',
            inputSchema: z
                .object({
                    apMac: apMacSchema,
                    ssidEntryId: ssidEntryIdSchema,
                    settings: apSsidOverrideUpdateSchema,
                    siteId: z.string().min(1).optional(),
                    dryRun: z.boolean().default(true),
                })
                .strict(),
            annotations: { destructiveHint: true },
        },
        wrapToolHandler('updateApSsidOverride', async ({ apMac, ssidEntryId, settings, siteId, dryRun }) =>
            toToolResult(await client.updateApSsidOverride(apMac, ssidEntryId, settings, siteId, dryRun))
        )
    );
}
