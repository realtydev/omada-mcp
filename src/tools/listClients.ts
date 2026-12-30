import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { OmadaClient } from '../omadaClient/index.js';
import { siteInputSchema, toToolResult, wrapToolHandler } from '../server/common.js';

export function registerListClientsTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'listClients',
        {
            description: 'List connected clients. Filter by name, IP, MAC or hostname substring, exact SSID and maximum signal in dBm.',
            inputSchema: siteInputSchema.extend({
                query: z.string().trim().min(1).optional(),
                ssid: z.string().min(1).optional(),
                maxRssi: z.number().min(-120).max(0).optional(),
            }).shape,
        },
        wrapToolHandler('listClients', async ({ siteId, query, ssid, maxRssi }) => {
            const clients = await client.listClients(siteId);
            return toToolResult(
                clients.filter((c) => {
                    const signal = c.rssi ?? c.signalLevel;
                    return (
                        (ssid === undefined || c.ssid === ssid) &&
                        (maxRssi === undefined || (typeof signal === 'number' && signal <= maxRssi)) &&
                        (!query ||
                            [c.name, c.ip, c.mac, c.hostName, c.id].some(
                                (field) => typeof field === 'string' && field.toLowerCase().includes(query.toLowerCase())
                            ))
                    );
                })
            );
        })
    );
}
