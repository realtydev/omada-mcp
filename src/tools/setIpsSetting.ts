import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';

const setIpsSettingSchema = z.object({
    siteId: z.string().min(1).optional(),
    enable: z.boolean(),
    mode: z.enum(['IDS', 'IPS']).optional().describe('Required when enabling. IDS logs threats. IPS also blocks them.'),
    level: z.union([z.string(), z.number()]).optional().describe('Required when enabling, e.g. Low, Medium or High.'),
    settings: z.record(z.string(), z.unknown()).optional().describe('Extra fields such as allowList. Overrides matching fields.'),
});

export function registerSetIpsSettingTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'setIpsSetting',
        {
            description:
                'Configure gateway IDS/IPS. Warn about lower throughput before enabling. A gateway can report read support yet reject writes. Check supported and reason. Mode and level follow the documented API and may vary by model.',
            inputSchema: setIpsSettingSchema.strict(),
            annotations: {
                destructiveHint: true,
            },
        },
        wrapToolHandler('setIpsSetting', async ({ siteId, enable, mode, level, settings }) =>
            toToolResult(
                await client.setIpsSetting(
                    {
                        enable,
                        ...(mode !== undefined && { mode }),
                        ...(level !== undefined && { level }),
                        ...settings,
                    },
                    siteId
                )
            )
        )
    );
}
