import { isAbsolute } from 'node:path';
import { z } from 'zod';
import { parseToolCategories } from './server/toolPolicy.js';
import { isValidBindAddress, isValidOrigin } from './utils/config-validations.js';
import { logger } from './utils/logger.js';

const createBooleanStringSchema = (defaultValue: boolean) =>
    z
        .union([z.literal('true'), z.literal('false')])
        .optional()
        .transform((value: 'true' | 'false' | undefined) => {
            if (value === undefined) return defaultValue;
            return value === 'true';
        });

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

const numericStringSchema = (maximum: number) =>
    z
        .string()
        .trim()
        .regex(/^\d+$/, 'Expected a positive decimal integer')
        .transform(Number)
        .pipe(z.number().int().positive().max(maximum))
        .optional();

const listStringSchema = z
    .string()
    .optional()
    .transform((value: string | undefined) =>
        value
            ? value
                  .split(',')
                  .map((s: string) => s.trim())
                  .filter(Boolean)
            : undefined
    );

const boundedIntegerStringSchema = (defaultValue: number, maximum: number) =>
    z
        .string()
        .optional()
        .transform((value) => (value === undefined ? defaultValue : Number(value)))
        .pipe(z.number().int().min(1).max(maximum));

const envSchema = z
    .object({
        // Omada Client Configuration
        baseUrl: z.string().url({ message: 'OMADA_BASE_URL must be a valid URL' }),
        authMode: z.enum(['oauth', 'web', 'api-key']).optional().default('oauth'),
        openApiKey: z
            .string()
            .regex(/^AK-[!-~]+$/, 'OMADA_OPENAPI_API_KEY must contain the raw AK- key')
            .optional(),
        clientId: z.string().min(1).optional(),
        clientSecret: z.string().min(1).optional(),
        omadacId: z.string().min(1, 'OMADA_OMADAC_ID is required'),
        mspId: z.string().min(1).optional(),
        authId: z.string().min(1).optional(),
        mspCustomers: z.string().trim().max(4096).optional(),
        transferDirectory: z.string().refine(isAbsolute, 'OMADA_TRANSFER_DIR must be an absolute directory').optional(),
        maxTransferBytes: boundedIntegerStringSchema(16 * 1024 * 1024, 64 * 1024 * 1024),
        siteId: z.string().min(1).optional(),
        webUsername: z.string().min(1).optional(),
        webPassword: z.string().min(1).optional(),
        strictSsl: createBooleanStringSchema(true),
        caFile: z.string().trim().min(1, 'OMADA_CA_FILE must be a non-empty path').optional(),
        apiSpec: z.enum(['auto', 'live', 'bundled']).optional().default('bundled'),
        requestTimeout: numericStringSchema(2_147_483_647),

        // MCP Generic Server Configuration
        logLevel: z.enum(['debug', 'info', 'warn', 'error', 'silent']).optional().default('info'),
        logFormat: z.enum(['plain', 'json', 'gcp-json']).optional().default('plain'),
        useHttp: createBooleanStringSchema(false),
        stateful: createBooleanStringSchema(false),
        toolProfile: z.enum(['full', 'read-only']).optional().default('full'),
        historyDirectory: z.string().refine(isAbsolute, 'OMADA_HISTORY_DIR must be absolute').optional(),
        responseMaxBytes: numericStringSchema(8388608).refine((v) => v === undefined || v >= 512, 'MCP_RESPONSE_MAX_BYTES must be at least 512'),
        catalogMode: z.enum(['standard', 'compact']).optional().default('standard'),
        toolCategories: z
            .string()
            .optional()
            .superRefine((value, context) => {
                try {
                    parseToolCategories(value);
                } catch (error) {
                    context.addIssue({ code: 'custom', message: error instanceof Error ? error.message : 'Invalid MCP_TOOL_CATEGORIES' });
                }
            }),

        // MCP Server HTTP/SSE Configuration
        httpPort: numericStringSchema(65_535),
        httpTransport: z.enum(['stream', 'sse']).optional().default('stream'),
        httpBindAddr: z.string().optional(),
        httpPath: z.string().optional(),
        httpEnableHealthcheck: createBooleanStringSchema(true),
        httpHealthcheckPath: z.string().optional(),
        httpAllowCors: createBooleanStringSchema(true),
        httpAllowedOrigins: listStringSchema,
        httpNgrokEnabled: createBooleanStringSchema(false),
        httpNgrokAuthToken: z.string().optional(),
        httpSessionIdleTimeoutMs: boundedIntegerStringSchema(1_800_000, 2_147_483_647),
        httpMaxSessions: boundedIntegerStringSchema(100, 100_000),
    })
    .refine((data) => data.authMode !== 'api-key' || Boolean(data.openApiKey), {
        message: 'OMADA_OPENAPI_API_KEY is required when OMADA_AUTH_MODE=api-key',
        path: ['openApiKey'],
    })
    .refine((data) => !data.caFile || data.strictSsl, {
        message: 'OMADA_CA_FILE requires OMADA_STRICT_SSL=true',
        path: ['caFile'],
    })
    .refine(
        (data) => {
            if (data.authMode === 'oauth' && (!data.clientId || !data.clientSecret)) {
                return false;
            }
            return true;
        },
        {
            message: 'OMADA_CLIENT_ID and OMADA_CLIENT_SECRET are required when OMADA_AUTH_MODE=oauth',
            path: ['authMode'],
        }
    )
    .refine(
        (data) => {
            if (data.authMode === 'web' && (!data.webUsername || !data.webPassword)) {
                return false;
            }
            return true;
        },
        {
            message: 'OMADA_WEB_USERNAME and OMADA_WEB_PASSWORD are required when OMADA_AUTH_MODE=web',
            path: ['authMode'],
        }
    )
    .refine(
        (data) => {
            // Validate httpBindAddr if provided
            if (data.httpBindAddr && !isValidBindAddress(data.httpBindAddr)) {
                return false;
            }
            return true;
        },
        {
            message: 'MCP_HTTP_BIND_ADDR must be a valid IPv4 or IPv6 address',
            path: ['httpBindAddr'],
        }
    )
    .superRefine((data, ctx) => {
        const invalidOrigin = data.httpAllowedOrigins?.find((origin) => !isValidOrigin(origin));
        if (invalidOrigin !== undefined) {
            ctx.addIssue({
                code: 'custom',
                message: `MCP_HTTP_ALLOWED_ORIGINS contains invalid origin: ${invalidOrigin}`,
                path: ['httpAllowedOrigins'],
            });
        }
    });

export type ToolProfile = 'full' | 'read-only';

export interface EnvironmentConfig {
    // Omada Client Configuration
    baseUrl: string;
    authMode: 'oauth' | 'web' | 'api-key';
    openApiKey?: string;
    clientId?: string;
    clientSecret?: string;
    omadacId: string;
    mspId?: string;
    authId?: string;
    /** Undefined preserves legacy routing. An explicit scope enables MSP customer routing. */
    mspCustomers?: readonly string[] | 'all';
    transferDirectory?: string;
    maxTransferBytes?: number;
    siteId?: string;
    webUsername?: string;
    webPassword?: string;
    strictSsl: boolean;
    caFile?: string;
    apiSpec?: 'auto' | 'live' | 'bundled';
    requestTimeout?: number;

    // MCP Generic Server Configuration
    logLevel: 'debug' | 'info' | 'warn' | 'error' | 'silent';
    logFormat: 'plain' | 'json' | 'gcp-json';
    useHttp: boolean;
    stateful: boolean;
    toolProfile?: ToolProfile;
    historyDirectory?: string;
    responseMaxBytes?: number;
    catalogMode?: 'standard' | 'compact';
    toolCategories?: string;

    // MCP Server HTTP/SSE Configuration
    httpPort?: number;
    httpTransport: 'stream' | 'sse';
    httpBindAddr?: string;
    httpPath?: string;
    httpEnableHealthcheck: boolean;
    httpHealthcheckPath?: string;
    httpAllowCors: boolean;
    httpAllowedOrigins?: string[];
    httpNgrokEnabled: boolean;
    httpNgrokAuthToken?: string;
    httpSessionIdleTimeoutMs?: number;
    httpMaxSessions?: number;
}

/** Opt in only with an explicit list of customer IDs or the standalone keyword "all". */
function parseCustomerList(value: string | undefined): EnvironmentConfig['mspCustomers'] {
    if (value === undefined) return undefined;
    if (value.toLowerCase() === 'all') return 'all';
    const entries = value.split(',').map((entry) => entry.trim());
    if (entries.some((entry) => !/^[A-Za-z0-9_-]{1,128}$/.test(entry) || entry.toLowerCase() === 'all')) {
        throw new Error('OMADA_MSP_CUSTOMERS must be a non-empty comma-separated list of customer IDs or the standalone keyword "all".');
    }
    return [...new Set(entries)];
}

export function validateMspCustomerScope(config: Pick<EnvironmentConfig, 'mspId' | 'omadacId' | 'mspCustomers'>): void {
    if (config.mspCustomers === undefined) return;
    if (!config.mspId) throw new Error('OMADA_MSP_CUSTOMERS requires OMADA_MSP_ID.');
    if (config.mspCustomers !== 'all') {
        if (config.mspCustomers.length === 0) throw new Error('OMADA_MSP_CUSTOMERS cannot be empty.');
        if (config.omadacId !== config.mspId && !config.mspCustomers.includes(config.omadacId)) {
            throw new Error(
                'The default customer (OMADA_OMADAC_ID) must be in OMADA_MSP_CUSTOMERS. Use the MSP ID as OMADA_OMADAC_ID for no default.'
            );
        }
    }
}

export function loadConfigFromEnv(env: NodeJS.ProcessEnv = process.env): EnvironmentConfig {
    const parsed = envSchema.safeParse({
        // Omada Client Configuration
        baseUrl: env.OMADA_BASE_URL,
        authMode: env.OMADA_AUTH_MODE,
        openApiKey: env.OMADA_AUTH_MODE === 'api-key' ? env.OMADA_OPENAPI_API_KEY : undefined,
        clientId: env.OMADA_CLIENT_ID,
        clientSecret: env.OMADA_CLIENT_SECRET,
        omadacId: env.OMADA_OMADAC_ID,
        mspId: env.OMADA_MSP_ID,
        authId: env.OMADA_AUTH_ID,
        mspCustomers: env.OMADA_MSP_CUSTOMERS,
        transferDirectory: env.OMADA_TRANSFER_DIR,
        maxTransferBytes: env.OMADA_MAX_TRANSFER_BYTES,
        siteId: env.OMADA_SITE_ID,
        webUsername: env.OMADA_WEB_USERNAME,
        webPassword: env.OMADA_WEB_PASSWORD,
        strictSsl: env.OMADA_STRICT_SSL,
        caFile: env.OMADA_CA_FILE,
        apiSpec: env.OMADA_API_SPEC,
        requestTimeout: env.OMADA_TIMEOUT,

        // MCP Generic Server Configuration
        logLevel: env.MCP_SERVER_LOG_LEVEL,
        logFormat: env.MCP_SERVER_LOG_FORMAT,
        useHttp: env.MCP_SERVER_USE_HTTP,
        stateful: env.MCP_SERVER_STATEFUL,
        toolProfile: env.MCP_TOOL_PROFILE,
        historyDirectory: env.OMADA_HISTORY_DIR,
        responseMaxBytes: env.MCP_RESPONSE_MAX_BYTES,
        catalogMode: env.MCP_CATALOG_MODE,
        toolCategories: env.MCP_TOOL_CATEGORIES,

        // MCP Server HTTP/SSE Configuration
        httpPort: env.MCP_HTTP_PORT,
        httpTransport: env.MCP_HTTP_TRANSPORT,
        httpBindAddr: env.MCP_HTTP_BIND_ADDR,
        httpPath: env.MCP_HTTP_PATH,
        httpEnableHealthcheck: env.MCP_HTTP_ENABLE_HEALTHCHECK,
        httpHealthcheckPath: env.MCP_HTTP_HEALTHCHECK_PATH,
        httpAllowCors: env.MCP_HTTP_ALLOW_CORS,
        httpAllowedOrigins: env.MCP_HTTP_ALLOWED_ORIGINS,
        httpNgrokEnabled: env.MCP_HTTP_NGROK_ENABLED,
        httpNgrokAuthToken: env.MCP_HTTP_NGROK_AUTH_TOKEN,
        httpSessionIdleTimeoutMs: env.MCP_HTTP_SESSION_IDLE_TIMEOUT_MS,
        httpMaxSessions: env.MCP_HTTP_MAX_SESSIONS,
    });

    if (!parsed.success) {
        const messages = parsed.error.issues.map((issue: z.ZodIssue) => issue.message);
        throw new Error(`Invalid environment configuration:\n${messages.join('\n')}`);
    }

    const mspCustomers = parseCustomerList(parsed.data.mspCustomers);
    validateMspCustomerScope({ mspId: parsed.data.mspId, omadacId: parsed.data.omadacId, mspCustomers });

    // Determine default httpPath based on transport if not explicitly set
    const defaultPath = parsed.data.httpTransport === 'sse' ? '/sse' : '/mcp';
    const httpPath = parsed.data.httpPath ?? defaultPath;

    // Set default bind address and allowed origins for security
    const httpBindAddr = parsed.data.httpBindAddr ?? '127.0.0.1';
    let httpAllowedOrigins = parsed.data.httpAllowedOrigins ?? ['127.0.0.1', 'localhost'];

    // If wildcard is present, use empty array to disable SDK origin validation
    // (we'll handle it in our error handler with better logging)
    if (httpAllowedOrigins.includes('*')) {
        logger.warn('Wildcard (*) origin allowed - origin validation is disabled. This should only be used in development.');
        httpAllowedOrigins = [];
    }

    return {
        // Omada Client Configuration
        baseUrl: parsed.data.baseUrl.replace(/\/$/, ''),
        authMode: parsed.data.authMode,
        openApiKey: parsed.data.openApiKey,
        clientId: parsed.data.clientId,
        clientSecret: parsed.data.clientSecret,
        omadacId: parsed.data.omadacId,
        mspId: parsed.data.mspId,
        authId: parsed.data.authId,
        mspCustomers,
        transferDirectory: parsed.data.transferDirectory,
        maxTransferBytes: parsed.data.maxTransferBytes,
        siteId: parsed.data.siteId,
        webUsername: parsed.data.webUsername,
        webPassword: parsed.data.webPassword,
        strictSsl: parsed.data.strictSsl,
        caFile: parsed.data.caFile,
        apiSpec: parsed.data.apiSpec,
        requestTimeout: parsed.data.requestTimeout ?? DEFAULT_REQUEST_TIMEOUT_MS,

        // MCP Generic Server Configuration
        logLevel: parsed.data.logLevel,
        logFormat: parsed.data.logFormat,
        useHttp: parsed.data.useHttp,
        stateful: parsed.data.stateful,
        toolProfile: parsed.data.toolProfile,
        historyDirectory: parsed.data.historyDirectory,
        responseMaxBytes: parsed.data.responseMaxBytes,
        catalogMode: parsed.data.catalogMode,
        toolCategories: parsed.data.toolCategories,

        // MCP Server HTTP/SSE Configuration
        httpPort: parsed.data.httpPort,
        httpTransport: parsed.data.httpTransport,
        httpBindAddr,
        httpPath,
        httpEnableHealthcheck: parsed.data.httpEnableHealthcheck,
        httpHealthcheckPath: parsed.data.httpHealthcheckPath,
        httpAllowCors: parsed.data.httpAllowCors,
        httpAllowedOrigins,
        httpNgrokEnabled: parsed.data.httpNgrokEnabled,
        httpNgrokAuthToken: parsed.data.httpNgrokAuthToken,
        httpSessionIdleTimeoutMs: parsed.data.httpSessionIdleTimeoutMs,
        httpMaxSessions: parsed.data.httpMaxSessions,
    };
}
