import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';
import { CLIENT_TIMELINE_TYPES } from '../types/index.js';

const getClientTimelineSchema = z.object({
    siteId: z.string().min(1).optional(),
    clientMac: z.string().min(1, 'clientMac is required').describe('Client MAC address, like AA-BB-CC-DD-EE-FF'),
    timeStart: z.number().int().optional().describe('Start of time range, epoch milliseconds (default: 24 hours before timeEnd)'),
    timeEnd: z.number().int().optional().describe('End of time range, epoch milliseconds (default: now)'),
    type: z
        .enum(CLIENT_TIMELINE_TYPES)
        .optional()
        .describe('Timeline to read: connection, association, roaming or disconnection (default: connection)'),
});

export function registerGetClientTimelineTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'getClientTimeline',
        {
            description:
                "Get one client's connect, disconnect, roam, block and auth events over a time range. Works after controller 6.x moved client events out of the site event log.",
            inputSchema: getClientTimelineSchema.shape,
        },
        wrapToolHandler('getClientTimeline', async ({ siteId, clientMac, timeStart, timeEnd, type }) =>
            toToolResult(await client.getClientTimeline({ siteId, clientMac, timeStart, timeEnd, type }))
        )
    );
}
