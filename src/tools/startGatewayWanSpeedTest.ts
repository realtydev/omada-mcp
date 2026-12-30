import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';

const port = z
    .string()
    .regex(/^[a-zA-Z0-9_.:-]{1,128}$/)
    .optional();
export function registerStartGatewayWanSpeedTest(server: McpServer, client: OmadaClient) {
    server.registerTool(
        'startGatewayWanSpeedTest',
        {
            description:
                'Preview available WAN IDs. Uses bandwidth. After explicit approval, select one portUuid or virtualWanId and set dryRun:false. Wait for a fresh result by default. Never repeat an uncertain start.',
            inputSchema: z.strictObject({
                siteId: z.string().min(1).optional(),
                gatewayMac: z.string().regex(/^(?:[a-f0-9]{12}|(?:[a-f0-9]{2}[:-]){5}[a-f0-9]{2})$/i),
                portUuid: port,
                virtualWanId: port,
                dryRun: z.boolean().default(true),
                wait: z.boolean().default(true),
            }),
            annotations: { destructiveHint: true, idempotentHint: false },
        },
        wrapToolHandler('startGatewayWanSpeedTest', async (args, extra) => toToolResult(await client.startGatewayWanSpeedTest(args, extra.signal)))
    );
}
