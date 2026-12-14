import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { parse } from 'dotenv';
import { z } from 'zod';
import { loadConfigFromEnv } from './config.js';
import { createConfiguredOmadaClient } from './omadaClient/mspCustomers.js';

const paths = z
    .array(
        z.strictObject({
            name: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,39}$/),
            envFile: z.string().refine(isAbsolute),
        })
    )
    .min(1)
    .max(12);

export async function loadControllers(file: string, env: NodeJS.ProcessEnv = process.env) {
    if (!isAbsolute(file)) throw new Error('OMADA_CONTROLLERS_FILE must be absolute.');
    let entries;
    try {
        entries = paths.parse(JSON.parse(await readFile(file, 'utf8')));
    } catch {
        throw new Error('Expected a JSON array of 1–12 controllers with name and absolute envFile.');
    }
    if (new Set(entries.map((e) => e.name.toLowerCase())).size !== entries.length) throw new Error('Use unique controller names.');
    const host = Object.fromEntries(Object.entries(env).filter(([key]) => key.startsWith('MCP_')));
    const controllers = [];
    let hostConfig;
    for (const { name, envFile } of entries) {
        try {
            // Only this member's file supplies credentials, site, TLS, transfers and policy.
            const values = parse(await readFile(envFile));
            if (values.OMADA_CONTROLLERS_FILE || values.OMADA_MSP_CUSTOMERS) throw new Error();
            const config = loadConfigFromEnv({ MCP_TOOL_PROFILE: 'read-only', ...values });
            const client = createConfiguredOmadaClient(config);
            controllers.push({ name, client, options: config });
            hostConfig ??= loadConfigFromEnv({ ...Object.fromEntries(Object.entries(values).filter(([key]) => key.startsWith('OMADA_'))), ...host });
        } catch {
            throw new Error(
                'Invalid controller configuration for ' +
                    name +
                    '. Check its standalone env file, TLS and host policy. Use a separate server for dynamic MSP routing.'
            );
        }
    }
    if (!hostConfig) throw new Error('No controllers configured.');
    return { client: controllers[0].client, config: { ...hostConfig, controllers } };
}
