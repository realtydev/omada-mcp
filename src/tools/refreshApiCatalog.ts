import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';

export function registerRefreshApiCatalogTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'refreshApiCatalog',
        {
            description:
                'Call with {} first. Live generation can exhaust controller memory. Ask the operator before setting confirmLive. Bundled mode stays offline.',
            inputSchema: z
                .object({ confirmLive: z.boolean().optional().describe('Only after the operator accepts the controller memory risk.') })
                .strict(),
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false },
        },
        wrapToolHandler('refreshApiCatalog', async ({ confirmLive }) => toToolResult(await client.refreshApiCatalog(confirmLive)))
    );
}
