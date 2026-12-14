import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';

const setApRadioSchema = z.object({
    siteId: z.string().min(1).optional(),
    apMac: z.string().min(1, 'apMac is required').describe('AP MAC address, like AA-BB-CC-DD-EE-FF'),
    band: z.enum(['2g', '5g', '5g2', '6g']).describe('5g selects the first 5 GHz radio, 5g2 the second.'),
    radioEnable: z.boolean().optional().describe('Enable or disable this radio'),
    channel: z.number().int().min(0).optional().describe('Index in the AP channel list (0 = auto). Channel numbers differ from indexes.'),
    channelWidth: z
        .number()
        .int()
        .min(2)
        .max(10)
        .optional()
        .describe('Channel width code: 2=20MHz, 3=40MHz, 4=2.4G auto, 5=80MHz, 6=5G auto, 7=160MHz, 8=160/80/40/20, 9=240MHz, 10=320MHz'),
    txPowerLevel: z.number().int().min(0).max(4).optional().describe('Tx power level: 0=low, 1=medium, 2=high, 3=custom, 4=auto'),
    txPower: z
        .number()
        .int()
        .positive()
        .optional()
        .describe('Tx power in dBm; applies with txPowerLevel 3 (custom), which is set implicitly when txPowerLevel is omitted'),
    dryRun: z.boolean().optional().default(false).describe('Return the diff and the exact PATCH body without writing anything (default: false)'),
});

export function registerSetApRadioTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'setApRadio',
        {
            description:
                'Change AP radio state, channel index, width or power. May disconnect every client on the band. Reads back settings and fails on mismatch. Verified changes preserving the configuration shape may include a rollbackReceipt.',
            inputSchema: setApRadioSchema.strict(),
            annotations: {
                destructiveHint: true,
            },
        },
        wrapToolHandler('setApRadio', async ({ apMac, band, siteId, dryRun, ...settings }) =>
            toToolResult(await client.setApRadio(apMac, band, settings, siteId, dryRun))
        )
    );
}
