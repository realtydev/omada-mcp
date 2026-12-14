import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';
import { ssidUpdateSchema } from '../utils/ssid-update-schema.js';

const updateSsidSchema = z.object({
    wlanId: z.string().min(1, 'wlanId is required. Use getWlanGroupList to get available WLAN group IDs.'),
    ssidId: z.string().min(1, 'ssidId is required. Use getSsidList to get available SSID IDs.'),
    siteId: z.string().min(1).optional(),
    dryRun: z.boolean().optional().describe('Preview redacted changes without writing. Omit or use false to apply and verify.'),
    ssid: ssidUpdateSchema.describe(
        'Partial basic fields from getSsidDetail. Supply missing required values such as mloEnable. To preserve a masked WPA-Personal key, provide the actual pskSetting.securityKey.'
    ),
});

export function registerUpdateSsidTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'updateSsid',
        {
            description:
                'Edit SSID name, band, security, VLAN, PSK, PMF or roaming. Use setSsidEnable for on/off. Preserves siblings and verifies requested fields. Never replay an unknown write. Only verified open/enterprise edits may yield a rollbackReceipt.',
            inputSchema: updateSsidSchema.strict(),
            annotations: {
                destructiveHint: true,
            },
        },
        wrapToolHandler('updateSsid', async ({ wlanId, ssidId, siteId, ssid, dryRun }) =>
            toToolResult(await (dryRun ? client.updateSsid(wlanId, ssidId, ssid, siteId, true) : client.updateSsid(wlanId, ssidId, ssid, siteId)))
        )
    );
}
