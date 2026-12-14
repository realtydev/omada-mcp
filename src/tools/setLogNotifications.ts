import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';

const notificationChangeSchema = z.object({
    key: z.string().min(1).describe('Site notification key, e.g. W_C_ROAM'),
    enable: z.boolean().describe('Log and show this type'),
    email: z.boolean().optional().describe('Email. Omit to preserve.'),
    webhook: z.boolean().optional().describe('Webhook (Pro only). Omit to preserve.'),
});

const setLogNotificationsSchema = z.object({
    siteId: z.string().min(1).optional(),
    events: z.array(notificationChangeSchema).optional().describe('Events, e.g. W_C_ROAM, DEV_CONN'),
    alerts: z.array(notificationChangeSchema).optional().describe('Alerts, e.g. DEV_DISCONN, AP_CPU_EX'),
    dryRun: z.boolean().optional().default(false).describe('Return the diff without writing anything (default: false)'),
});

export function registerSetLogNotificationsTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'setLogNotifications',
        {
            description:
                'Toggle named site alert or event notifications. Rejects unknown keys, preserves other settings and verifies the diff after writing.',
            inputSchema: setLogNotificationsSchema.strict(),
            annotations: {
                destructiveHint: true,
            },
        },
        wrapToolHandler('setLogNotifications', async ({ siteId, events, alerts, dryRun }) =>
            toToolResult(await client.setLogNotifications({ siteId, events, alerts, dryRun }))
        )
    );
}
