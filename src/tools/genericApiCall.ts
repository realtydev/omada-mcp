import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';
import { ToolAccessPolicy } from '../server/toolPolicy.js';

const genericApiCallSchema = z.object({
    method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
    path: z.string().min(1, 'path is required (e.g. /sites/{siteId}/firewall)'),
    version: z.enum(['v1', 'v2']).optional().default('v1'),
    body: z.record(z.string(), z.unknown()).optional(),
    queryParams: z.record(z.string(), z.unknown()).optional(),
});

export function registerGenericApiCallTool(server: McpServer, client: OmadaClient, policy = new ToolAccessPolicy()): void {
    server.registerTool(
        'genericApiCall',
        {
            description:
                'Call a public Open API path relative to the automatic omadacId prefix, e.g. /sites/{siteId}/firewall. Use dedicated tools for internal endpoints such as OC200 firewall ACLs, IP groups and static routes.',
            inputSchema: genericApiCallSchema.strict(),
            annotations: {
                destructiveHint: policy.permitsWrites,
                ...(!policy.permitsWrites ? { readOnlyHint: true } : {}),
            },
        },
        wrapToolHandler('genericApiCall', async ({ method, path, version, body, queryParams }) => {
            policy.assertGeneric(method, path, version, queryParams);
            return toToolResult(await client.genericApiCall(method, path, version, body, queryParams));
        })
    );
}
