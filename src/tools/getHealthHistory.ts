import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';
import { annotations, mac, windowInput } from './reportSchemas.js';

export function registerHealthHistory(server: McpServer, client: OmadaClient) {
    server.registerTool(
        'getHealthHistory',
        {
            description: 'Up to 7 days of scores. Device and client views need mac. Detail covers the last day.',
            inputSchema: windowInput.extend({ view: z.enum(['site', 'wifi', 'clients', 'ap', 'switch', 'gateway', 'client']).default('site'), mac }),
            annotations,
        },
        wrapToolHandler('getHealthHistory', async (args) => toToolResult(await client.getHealthHistory(args)))
    );
}
