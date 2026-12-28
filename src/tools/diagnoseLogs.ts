import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';

const diagnoseLogsSchema = z
    .object({
        siteId: z.string().min(1).optional(),
        timeStart: z.number().int().nonnegative().optional().describe('Epoch ms, default 24 hours before timeEnd'),
        timeEnd: z.number().int().nonnegative().optional().describe('Epoch ms, default now'),
        pageSize: z.number().int().min(1).max(200).optional().default(100).describe('First page per source'),
    })
    .strict()
    .refine((value) => value.timeStart === undefined || value.timeEnd === undefined || value.timeStart <= value.timeEnd, {
        message: 'timeStart must be at or before timeEnd.',
        path: ['timeStart'],
    });

export function registerDiagnoseLogsTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'diagnoseLogs',
        {
            description:
                'Check site events and alerts over the last 24h by default. Reports errors, totals and truncation by source. Empty results alone cannot establish health.',
            inputSchema: diagnoseLogsSchema,
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
        },
        wrapToolHandler('diagnoseLogs', async ({ siteId, timeStart, timeEnd, pageSize }) =>
            toToolResult(await client.diagnoseLogs(siteId, timeStart, timeEnd, pageSize))
        )
    );
}
