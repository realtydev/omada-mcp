import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';

const emptySchema = z.object({});

export function registerListSitesTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'listSites',
        {
            description:
                'List sites and IDs. Call this first if OMADA_SITE_ID is unset, then pass a site ID to site-scoped tools. sitePublicIp can be a LAN address. Use getGatewayWanStatus for WAN IPs.',
            inputSchema: emptySchema.shape,
        },
        wrapToolHandler('listSites', async () => toToolResult(await client.listSites()))
    );
}
