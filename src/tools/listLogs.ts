import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';
import { createPaginationSchema } from '../utils/pagination-schema.js';

const listLogsSchema = z.object({
    siteId: z.string().min(1).optional(),
    ...createPaginationSchema(),
});

export function registerListLogsTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'listLogs',
        {
            description: 'List site system logs and configuration changes.',
            inputSchema: listLogsSchema.shape,
        },
        wrapToolHandler('listLogs', async ({ siteId, page, pageSize }) => toToolResult(await client.listLogs(siteId, page, pageSize)))
    );
}
