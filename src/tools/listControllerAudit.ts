import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { OmadaClient } from '../omadaClient/index.js';
import { structuredResult, wrapToolHandler } from '../server/common.js';
import { controllerAuditOutput } from './outputSchemas.js';
import { annotations, page, pageSize } from './reportSchemas.js';

export function registerControllerAudit(server: McpServer, client: OmadaClient) {
    server.registerTool(
        'listControllerAudit',
        {
            description: 'Controller audit metadata only. For site logs use listLogs.',
            outputSchema: controllerAuditOutput,
            inputSchema: z.strictObject({
                page,
                pageSize,
                searchKey: z.string().trim().min(1).max(128).optional(),
            }),
            annotations,
        },
        wrapToolHandler('listControllerAudit', async (args) => structuredResult(await client.listControllerAudit(args)))
    );
}
