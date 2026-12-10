import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { apLoadBalanceSettingsSchema } from '../omadaClient/apLoadBalance.js';
import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';
import { apRadioBands } from '../types/apRadio.js';
import { apMacSchema } from '../utils/ap-mac.js';

const inputSchema = apLoadBalanceSettingsSchema.extend({
    siteId: z.string().min(1).optional(),
    apMac: apMacSchema,
    band: z.enum(apRadioBands),
    dryRun: z.boolean().default(true),
});

export function registerSetApLoadBalanceTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'setApLoadBalance',
        {
            description:
                'Preview or set the maximum client limit and minimum RSSI on one AP radio band. Preserves other observed load-balancing fields and checks each flag and value by reading back after a write. A minimum RSSI can disconnect clients with a weak signal.',
            inputSchema,
            annotations: { destructiveHint: true },
        },
        wrapToolHandler('setApLoadBalance', async ({ apMac, band, siteId, dryRun, ...settings }) =>
            toToolResult(await client.setApLoadBalance(apMac, band, settings, siteId, dryRun))
        )
    );
}
