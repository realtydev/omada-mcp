import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { clientApplicationTrafficOptionsSchema } from '../omadaClient/clientApplicationTraffic.js';
import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';

export function registerGetClientApplicationTrafficTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'getClientApplicationTraffic',
        {
            description:
                'Read native application counters and DPI settings for one MAC over up to 24h (epoch seconds). Empty results can reflect OC200 analytics limits. Treat missing usage as unknown.',
            inputSchema: clientApplicationTrafficOptionsSchema,
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
        },
        wrapToolHandler('getClientApplicationTraffic', async (args) => toToolResult(await client.getClientApplicationTraffic(args)))
    );
}
