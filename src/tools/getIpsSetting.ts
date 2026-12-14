import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import type { OmadaClient } from '../omadaClient/index.js';
import { siteInputSchema, toToolResult, wrapToolHandler } from '../server/common.js';

export function registerGetIpsSettingTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'getIpsSetting',
        {
            description: 'Check gateway IDS/IPS support, mode and sensitivity. An empty getThreatList can mean detection is disabled.',
            inputSchema: siteInputSchema.shape,
        },
        wrapToolHandler('getIpsSetting', async ({ siteId }) => toToolResult(await client.getIpsSetting(siteId)))
    );
}
