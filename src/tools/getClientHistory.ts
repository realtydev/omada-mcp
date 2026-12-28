import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';

const getClientHistorySchema = z.object({
    siteId: z.string().min(1).optional(),
    clientMac: z.string().min(1, 'clientMac is required').describe('Example AA-BB-CC-DD-EE-FF'),
    timeStart: z.number().int().optional().describe('Epoch ms, default 7 days before timeEnd'),
    timeEnd: z.number().int().optional().describe('Epoch ms, default now'),
    roamTimeline: z.boolean().optional().default(false).describe('Detect roams between consecutive wireless sessions on different APs'),
    maxGapSeconds: z.number().min(0).optional().describe('Maximum gap between sessions for a roam, default 60 seconds'),
});

export function registerGetClientHistoryTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'getClientHistory',
        {
            description:
                'List client association sessions (time, duration, AP, SSID) and optional AP roams, oldest first. For missing recent sessions on 6.x try getClientTimeline.',
            inputSchema: getClientHistorySchema.shape,
        },
        wrapToolHandler('getClientHistory', async ({ siteId, clientMac, timeStart, timeEnd, roamTimeline, maxGapSeconds }) =>
            toToolResult(await client.getClientHistory({ siteId, clientMac, timeStart, timeEnd, roamTimeline, maxGapSeconds }))
        )
    );
}
