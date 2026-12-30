import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';
import { annotations } from './reportSchemas.js';

export function registerFirmwareOverview(server: McpServer, client: OmadaClient) {
    server.registerTool(
        'getFirmwareOverview',
        {
            description: 'Firmware, upgrade settings, tasks and logs. First 50 per list.',
            inputSchema: z.strictObject({}),
            annotations,
        },
        wrapToolHandler('getFirmwareOverview', async () => toToolResult(await client.getFirmwareOverview()))
    );
}
