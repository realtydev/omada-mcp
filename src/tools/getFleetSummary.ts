import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { OmadaClient } from '../omadaClient/index.js';
import { structuredResult, wrapToolHandler } from '../server/common.js';
import { fleetSummaryOutput } from './outputSchemas.js';
import { annotations } from './reportSchemas.js';

export function registerFleetSummary(server: McpServer, client: OmadaClient) {
    server.registerTool(
        'getFleetSummary',
        {
            description: 'Device counts by site and type. Resume with nextSite as firstSite.',
            outputSchema: fleetSummaryOutput,
            inputSchema: z.strictObject({ firstSite: z.number().int().nonnegative().default(0) }),
            annotations,
        },
        wrapToolHandler('getFleetSummary', async ({ firstSite }) => structuredResult(await client.getFleetSummary(firstSite)))
    );
}
