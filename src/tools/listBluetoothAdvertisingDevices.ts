import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';
import { createPaginationSchema } from '../utils/pagination-schema.js';

export function registerListBluetoothAdvertisingDevicesTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'listBluetoothAdvertisingDevices',
        {
            description:
                'List a page of site devices that can be configured for Bluetooth advertising (iBeacon). Reads the controller inventory without starting a scan or changing advertising settings.',
            inputSchema: z.strictObject({ siteId: z.string().min(1).optional(), ...createPaginationSchema() }),
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
        },
        wrapToolHandler('listBluetoothAdvertisingDevices', async ({ siteId, page, pageSize }) =>
            toToolResult(await client.listBluetoothAdvertisingDevices(siteId, page, pageSize))
        )
    );
}
