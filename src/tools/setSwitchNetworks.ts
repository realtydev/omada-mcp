import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { OmadaClient } from '../omadaClient/index.js';
import { switchNetworkBatch, switchNetworkTarget } from '../omadaClient/switch.js';
import { structuredResult, wrapToolHandler } from '../server/common.js';

const setSwitchNetworksSchema = z.strictObject({
    siteId: z.string().min(1).optional(),
    switchMac: z.string().min(1, 'switchMac is required'),
    data: switchNetworkBatch,
    dryRun: z.boolean().default(true),
});

const targets = z.array(switchNetworkTarget);
const outputSchema = z.object({
    dryRun: z.boolean(),
    written: z.union([z.boolean(), z.literal('unknown')]),
    before: targets,
    requested: targets,
    requestBody: z.object({ applyList: targets }),
    verification: z.object({
        status: z.enum(['not-run', 'verified', 'unknown', 'mismatch']),
        attempts: z.number().int(),
        observed: targets.optional(),
        message: z.string().optional(),
    }),
});

export function registerSetSwitchNetworksTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'setSwitchNetworks',
        {
            description:
                'Enable or disable switch VLAN interfaces. Supply data.applyList with id, vlan and boolean status from getSwitchNetworks. Management VLANs are protected. Preview by default, then apply with dryRun=false and verify by readback.',
            inputSchema: setSwitchNetworksSchema,
            outputSchema,
            annotations: { destructiveHint: true },
        },
        wrapToolHandler('setSwitchNetworks', async ({ switchMac, data, siteId, dryRun }) =>
            structuredResult(await client.setSwitchNetworks(switchMac, data, siteId, dryRun))
        )
    );
}
