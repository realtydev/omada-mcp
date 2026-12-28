import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';
import { lanProfileSettings } from './lanNetworkSchemas.js';

const updateLanProfileSchema = z.object({
    siteId: z.string().min(1).optional(),
    profileId: z.string().min(1, 'profileId is required'),
    name: z.string().min(1, 'Profile name is required'),
    ...lanProfileSettings,
});

export function registerUpdateLanProfileTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'updateLanProfile',
        {
            description: 'Update LAN profile networks and port settings.',
            inputSchema: updateLanProfileSchema.strict(),
            annotations: {
                destructiveHint: true,
            },
        },
        wrapToolHandler('updateLanProfile', async ({ siteId, profileId, ...data }) =>
            toToolResult(await client.updateLanProfile(profileId, data, siteId))
        )
    );
}
