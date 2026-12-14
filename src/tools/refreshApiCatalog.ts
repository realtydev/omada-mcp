import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';

export function registerRefreshApiCatalogTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'refreshApiCatalog',
        {
            description: 'Refresh API documentation and report discovery issues. A failed live-only refresh keeps the previous catalog.',
            inputSchema: z.object({}).strict(),
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false },
        },
        wrapToolHandler('refreshApiCatalog', async () => toToolResult(await client.refreshApiCatalog()))
    );
}
