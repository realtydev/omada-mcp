import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { OmadaClient } from '../omadaClient/index.js';
import { structuredResult, wrapToolHandler } from '../server/common.js';
import { CLIENT_TIMELINE_TYPES } from '../types/index.js';

const getClientTimelineSchema = z.object({
    siteId: z.string().min(1).optional(),
    clientMac: z.string().min(1, 'clientMac is required').describe('Example AA-BB-CC-DD-EE-FF'),
    timeStart: z.number().int().optional().describe('Epoch ms, default 24 hours before timeEnd'),
    timeEnd: z.number().int().optional().describe('Epoch ms, default now'),
    type: z.enum(CLIENT_TIMELINE_TYPES).optional().describe('Defaults to connection'),
});

const timelineOutput = z.object({
    clientMac: z.string(),
    type: z.enum(CLIENT_TIMELINE_TYPES),
    timeStart: z.number().int(),
    timeEnd: z.number().int(),
    connections: z.array(
        z.object({
            mac: z.string().optional(),
            start: z.number().int().optional(),
            end: z.number().int().optional(),
            events: z.array(
                z.object({
                    time: z.number().int().optional(),
                    eventType: z.number().int().optional(),
                    eventName: z.string().optional(),
                    content: z.string().optional(),
                    attributes: z.record(z.string(), z.string().nullable()).optional(),
                })
            ),
        })
    ),
});

export function registerGetClientTimelineTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'getClientTimeline',
        {
            description: 'Read client connect, disconnect, roam, block and auth events. Try this when 6.x site logs omit recent activity.',
            inputSchema: getClientTimelineSchema.shape,
            outputSchema: timelineOutput,
        },
        wrapToolHandler('getClientTimeline', async ({ siteId, clientMac, timeStart, timeEnd, type }) =>
            structuredResult(await client.getClientTimeline({ siteId, clientMac, timeStart, timeEnd, type }))
        )
    );
}
