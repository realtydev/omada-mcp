import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';
import { createPaginationSchema } from '../utils/pagination-schema.js';

const getThreatListSchema = z.object({
    siteList: z.string().optional().describe('Comma-separated IDs, default all sites'),
    archived: z.boolean().describe('Include archived threats'),
    ...createPaginationSchema(10),
    startTime: z.number().int().describe('Epoch seconds'),
    endTime: z.number().int().describe('Epoch seconds'),
    severity: z.number().int().min(0).max(3).optional().describe('0 Critical, 1 Major, 2 Concerning, 3 Minor'),
    sortTime: z.enum(['asc', 'desc']).optional(),
    searchKey: z.string().optional().describe('Fuzzy search by description or classification'),
});

export function registerGetThreatListTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'getThreatList',
        {
            description: 'List threats across sites with severity, source and destination IPs, countries and classification.',
            inputSchema: getThreatListSchema.shape,
        },
        wrapToolHandler('getThreatList', async (args) => {
            const options = {
                siteList: args.siteList,
                archived: args.archived,
                page: args.page,
                pageSize: args.pageSize,
                startTime: args.startTime,
                endTime: args.endTime,
                severity: args.severity,
                sortTime: args.sortTime,
                searchKey: args.searchKey,
            };

            return toToolResult(await client.getThreatList(options));
        })
    );
}
