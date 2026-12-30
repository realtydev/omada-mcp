import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';
import { annotations, mac, page, windowInput } from './reportSchemas.js';

export function registerIncidents(server: McpServer, client: OmadaClient) {
    server.registerTool(
        'listIncidents',
        {
            description: 'Incidents and rankings. Filter by MAC or use incidentId alone. 100 per page.',
            inputSchema: windowInput.extend({
                mac,
                incidentId: z
                    .string()
                    .regex(/^[a-zA-Z0-9_-]{1,128}$/)
                    .optional(),
                anomalyCode: z.union([z.string().regex(/^\d{1,10}$/), z.number().int().nonnegative()]).optional(),
                category: z.number().int().nonnegative().optional(),
                page,
            }),
            annotations,
        },
        wrapToolHandler('listIncidents', async (args) => toToolResult(await client.listIncidents(args)))
    );
}
