import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';
import { dhcpReservationUpdateSchema, reservationMacSchema } from './dhcpReservationSchemas.js';

const schema = z
    .object({
        siteId: z.string().min(1).optional(),
        mac: reservationMacSchema,
        settings: dhcpReservationUpdateSchema.describe('Only fields to change'),
        dryRun: z.boolean().optional().default(false).describe('Preview the request and changes without writing'),
    })
    .strict();

export function registerUpdateDhcpReservationTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'updateDhcpReservation',
        {
            description: 'Update a DHCP reservation by MAC. Preserves other fields and skips unchanged settings. Check verification.status.',
            inputSchema: schema,
            annotations: { destructiveHint: true },
        },
        wrapToolHandler('updateDhcpReservation', async ({ mac, settings, siteId, dryRun }) =>
            toToolResult(await client.updateDhcpReservation(mac, settings, siteId, dryRun))
        )
    );
}
