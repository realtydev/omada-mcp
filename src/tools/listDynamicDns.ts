import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import type { OmadaClient } from '../omadaClient/index.js';
import { siteInputSchema, toToolResult, wrapToolHandler } from '../server/common.js';

export function registerListDynamicDnsTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'listDynamicDns',
        {
            description:
                "List Dynamic DNS (DDNS) entries with provider, domain, update status, IP and the controller's lastReported timestamp. The IP can be private behind another router. " +
                'Requires the internal web UI API (OMADA_WEB_USERNAME/OMADA_WEB_PASSWORD).',
            inputSchema: siteInputSchema.shape,
        },
        wrapToolHandler('listDynamicDns', async ({ siteId }) => toToolResult(await client.listDynamicDns(siteId)))
    );
}
