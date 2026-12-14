import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { OmadaClient } from '../omadaClient/index.js';
import { structuredResult, wrapToolHandler } from '../server/common.js';
import { mspCustomersOutput } from './outputSchemas.js';

const emptySchema = z.object({});

/** Registered only when MSP customer routing is explicitly enabled. */
export function registerListMspCustomersTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'listMspCustomers',
        {
            description:
                'List permitted MSP customers with their IDs and names. Pass an ID or exact name as customerId to customer-scoped tools. Use listSites to find a customer’s sites.',
            inputSchema: emptySchema.shape,
            outputSchema: mspCustomersOutput,
            annotations: { readOnlyHint: true },
        },
        wrapToolHandler('listMspCustomers', async () => structuredResult(await client.listMspCustomers()))
    );
}
