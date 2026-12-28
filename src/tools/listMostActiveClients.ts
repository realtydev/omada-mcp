import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import type { OmadaClient } from '../omadaClient/index.js';
import { siteInputSchema, toToolResult, wrapToolHandler } from '../server/common.js';

export function registerListMostActiveClientsTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'listMostActiveClients',
        {
            description: 'Rank top site clients by total traffic with name, MAC, type, model and wireless status.',
            inputSchema: siteInputSchema.shape,
        },
        wrapToolHandler('listMostActiveClients', async ({ siteId }) => toToolResult(await client.listMostActiveClients(siteId)))
    );
}
