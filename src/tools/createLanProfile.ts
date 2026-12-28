import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';
import { lanProfileSettings } from './lanNetworkSchemas.js';

const createLanProfileSchema = z.object({
    siteId: z.string().min(1).optional(),
    name: z.string().min(1, 'Profile name is required'),
    ...lanProfileSettings,
});

export function registerCreateLanProfileTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'createLanProfile',
        {
            description: 'Create a LAN profile with native and tagged networks and port settings.',
            inputSchema: createLanProfileSchema.strict(),
            annotations: {
                destructiveHint: true,
            },
        },
        wrapToolHandler('createLanProfile', async ({ siteId, ...data }) => toToolResult(await client.createLanProfile(data, siteId)))
    );
}
