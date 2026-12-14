import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';
import { apMacSchema } from '../utils/ap-mac.js';
import { maxNetknifePlanBytes, netknifeBandSchema, netknifeRadioSettingsSchema } from '../utils/netknife-plan.js';

const siteId = z.string().min(1).optional();

export function registerSetApRadioConfigTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'setApRadioConfig',
        {
            description:
                'Preview or set one AP radio using a Wi-Fi channel number, width in MHz, and named transmit-power mode. Accepts auto channel and width. Validates the AP’s available channels and reads back any applied changes.',
            inputSchema: netknifeRadioSettingsSchema.extend({
                apMac: apMacSchema,
                band: netknifeBandSchema,
                siteId,
                dryRun: z.boolean().default(true),
            }),
            annotations: { destructiveHint: true },
        },
        wrapToolHandler('setApRadioConfig', async ({ apMac, band, siteId: site, dryRun, ...settings }) =>
            toToolResult(await client.setApRadioConfig(apMac, band, settings, site, dryRun))
        )
    );
}

export function registerGetNetknifeStateTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'getNetknifeState',
        {
            description:
                'Read a site’s AP radio configuration, permitted channels and widths, and available RSSI thresholds. Returns a netknife-omada/1 state document for Wi-Fi planning.',
            inputSchema: z.strictObject({ siteId, siteName: z.string().max(256).optional() }),
            annotations: { readOnlyHint: true },
        },
        wrapToolHandler('getNetknifeState', async (options) => toToolResult(await client.getNetknifeState(options)))
    );
}

export function registerApplyNetknifePlanTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'applyNetknifePlan',
        {
            description:
                'Validate and preview or apply a netknife-omada/1 radio and RSSI plan on the selected site. Checks channel and width capabilities and skips stale baselines. Returns the pre-change state and per-AP outcomes. Applying changes can disconnect clients.',
            inputSchema: z.strictObject({
                siteId,
                plan: z.union([z.string().max(maxNetknifePlanBytes), z.record(z.string(), z.unknown())]),
                dryRun: z.boolean().default(true),
                force: z.boolean().default(false).describe('Allow stale plan baselines. Target identity and live preflight checks still apply.'),
                stopOnError: z.boolean().default(true),
            }),
            annotations: { destructiveHint: true },
        },
        wrapToolHandler('applyNetknifePlan', async ({ plan, ...options }) => toToolResult(await client.applyNetknifePlan(plan, options)))
    );
}
