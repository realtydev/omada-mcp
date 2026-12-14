import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { OmadaClient } from '../omadaClient/index.js';
import { rfPlanningOptionsSchema } from '../omadaClient/rfPlanning.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';

export function registerGetRfPlanningStatusTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'getRfPlanningStatus',
        {
            description:
                'Read RF planning status, deployment evidence and one history page without scanning. Supply planningHistoryId for AP/radio details. Past success cannot establish current RF health.',
            inputSchema: rfPlanningOptionsSchema,
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
        },
        wrapToolHandler('getRfPlanningStatus', async (args) => toToolResult(await client.getRfPlanningStatus(args)))
    );
}
