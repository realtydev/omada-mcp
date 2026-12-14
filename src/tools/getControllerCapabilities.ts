import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';

const capabilitiesSchema = z
    .object({
        siteId: z.string().trim().min(1).max(128).optional(),
        wlanId: z.string().trim().min(1).max(128).optional().describe('Supply with ssidId to inspect exactly one SSID; no site scan is performed.'),
        ssidId: z.string().trim().min(1).max(128).optional(),
    })
    .strict()
    .refine((value) => (value.wlanId === undefined) === (value.ssidId === undefined), 'Provide both wlanId and ssidId for SSID evidence.');

export function registerGetControllerCapabilitiesTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'getControllerCapabilities',
        {
            description:
                'Check controller version, mode, API documentation and MSP limits. Supply wlanId and ssidId to check for missing fields such as mloEnable. Documentation alone cannot confirm hardware support.',
            inputSchema: capabilitiesSchema,
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
        },
        wrapToolHandler('getControllerCapabilities', async (options) => toToolResult(await client.getControllerCapabilities(options)))
    );
}
