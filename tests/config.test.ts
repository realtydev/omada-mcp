import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfigFromEnv } from '../src/config.js';
import * as loggerModule from '../src/utils/logger.js';

describe('config', () => {
    let mockEnv: NodeJS.ProcessEnv;

    beforeEach(() => {
        // Create a minimal valid environment
        mockEnv = {
            OMADA_BASE_URL: 'https://omada.example.com',
            OMADA_CLIENT_ID: 'test-client-id',
            OMADA_CLIENT_SECRET: 'test-client-secret',
            OMADA_OMADAC_ID: 'test-omadac-id',
        };

        // Mock logger to avoid console output during tests
        vi.spyOn(loggerModule.logger, 'warn').mockImplementation(() => {
            // Mock implementation
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('loadConfigFromEnv', () => {
        it('validates explicit category scopes without changing the default profile', () => {
            expect(loadConfigFromEnv(mockEnv).toolCategories).toBeUndefined();
            expect(loadConfigFromEnv({ ...mockEnv, MCP_TOOL_CATEGORIES: 'all:r,wireless:rw' })).toMatchObject({
                toolProfile: 'full',
                catalogMode: 'standard',
                toolCategories: 'all:r,wireless:rw',
            });
            expect(loadConfigFromEnv({ ...mockEnv, MCP_TOOL_PROFILE: 'read-only', MCP_TOOL_CATEGORIES: 'all:rw' })).toMatchObject({
                toolProfile: 'read-only',
                toolCategories: 'all:rw',
            });
            for (const value of ['', 'all:admin', 'wireles:rw', 'all:r,all:rw'])
                expect(() => loadConfigFromEnv({ ...mockEnv, MCP_TOOL_CATEGORIES: value })).toThrow('MCP_TOOL_CATEGORIES');
        });
        it('defaults and validates API specification selection', () => {
            expect(loadConfigFromEnv(mockEnv).apiSpec).toBe('bundled');
            for (const mode of ['auto', 'live', 'bundled']) {
                expect(loadConfigFromEnv({ ...mockEnv, OMADA_API_SPEC: mode }).apiSpec).toBe(mode);
            }
            expect(() => loadConfigFromEnv({ ...mockEnv, OMADA_API_SPEC: 'https://external.invalid/spec' })).toThrow('Invalid environment');
        });
        it('should load valid configuration with required fields only', () => {
            const config = loadConfigFromEnv(mockEnv);

            expect(config.baseUrl).toBe('https://omada.example.com');
            expect(config.authMode).toBe('oauth');
            expect(config.clientId).toBe('test-client-id');
            expect(config.clientSecret).toBe('test-client-secret');
            expect(config.omadacId).toBe('test-omadac-id');
            expect(config.siteId).toBeUndefined();
            expect(config.strictSsl).toBe(true); // Default
            expect(config.logLevel).toBe('info'); // Default
            expect(config.logFormat).toBe('plain'); // Default
            expect(config.useHttp).toBe(false); // Default
            expect(config.stateful).toBe(false); // Default
        });

        it('defaults and validates bounded HTTP session settings', () => {
            expect(loadConfigFromEnv(mockEnv)).toMatchObject({ httpSessionIdleTimeoutMs: 1_800_000, httpMaxSessions: 100 });
            expect(loadConfigFromEnv({ ...mockEnv, MCP_HTTP_SESSION_IDLE_TIMEOUT_MS: '1000', MCP_HTTP_MAX_SESSIONS: '2' })).toMatchObject({
                httpSessionIdleTimeoutMs: 1000,
                httpMaxSessions: 2,
            });
            for (const value of ['0', '-1', '1.5', 'Infinity', 'NaN', '10ms', '']) {
                expect(() => loadConfigFromEnv({ ...mockEnv, MCP_HTTP_SESSION_IDLE_TIMEOUT_MS: value })).toThrow('Invalid environment configuration');
                expect(() => loadConfigFromEnv({ ...mockEnv, MCP_HTTP_MAX_SESSIONS: value })).toThrow('Invalid environment configuration');
            }
            expect(() => loadConfigFromEnv({ ...mockEnv, MCP_HTTP_SESSION_IDLE_TIMEOUT_MS: '2147483648' })).toThrow();
            expect(() => loadConfigFromEnv({ ...mockEnv, MCP_HTTP_MAX_SESSIONS: '100001' })).toThrow();
        });

        it('defaults to the complete tool profile and accepts the read-only profile', () => {
            expect(loadConfigFromEnv(mockEnv).toolProfile).toBe('full');
            expect(loadConfigFromEnv({ ...mockEnv, MCP_TOOL_PROFILE: 'read-only' }).toolProfile).toBe('read-only');
            expect(() => loadConfigFromEnv({ ...mockEnv, MCP_TOOL_PROFILE: 'admin' })).toThrow('Invalid environment configuration');
            expect(() => loadConfigFromEnv({ ...mockEnv, MCP_TOOL_PROFILE: '' })).toThrow('Invalid environment configuration');
        });

        it('should strip trailing slash from baseUrl', () => {
            mockEnv.OMADA_BASE_URL = 'https://omada.example.com/';
            const config = loadConfigFromEnv(mockEnv);

            expect(config.baseUrl).toBe('https://omada.example.com');
        });

        it('should throw error if OMADA_BASE_URL is missing', () => {
            delete mockEnv.OMADA_BASE_URL;

            expect(() => loadConfigFromEnv(mockEnv)).toThrow('Invalid environment configuration');
        });

        it('should throw error if OMADA_BASE_URL is not a valid URL', () => {
            mockEnv.OMADA_BASE_URL = 'not-a-url';

            expect(() => loadConfigFromEnv(mockEnv)).toThrow('Invalid environment configuration');
        });

        it('should throw error if OMADA_CLIENT_ID is missing', () => {
            delete mockEnv.OMADA_CLIENT_ID;

            expect(() => loadConfigFromEnv(mockEnv)).toThrow('OMADA_CLIENT_ID and OMADA_CLIENT_SECRET are required when OMADA_AUTH_MODE=oauth');
        });

        it('should throw error if OMADA_CLIENT_SECRET is missing', () => {
            delete mockEnv.OMADA_CLIENT_SECRET;

            expect(() => loadConfigFromEnv(mockEnv)).toThrow('OMADA_CLIENT_ID and OMADA_CLIENT_SECRET are required when OMADA_AUTH_MODE=oauth');
        });

        it('should throw error if OMADA_OMADAC_ID is missing', () => {
            delete mockEnv.OMADA_OMADAC_ID;

            expect(() => loadConfigFromEnv(mockEnv)).toThrow('Invalid environment configuration');
        });

        it('should accept optional OMADA_SITE_ID', () => {
            mockEnv.OMADA_SITE_ID = 'test-site-id';
            const config = loadConfigFromEnv(mockEnv);

            expect(config.siteId).toBe('test-site-id');
        });

        it('should accept web auth mode without OAuth credentials', () => {
            mockEnv = {
                OMADA_BASE_URL: 'https://omada.example.com',
                OMADA_AUTH_MODE: 'web',
                OMADA_OMADAC_ID: 'test-omadac-id',
                OMADA_WEB_USERNAME: 'admin',
                OMADA_WEB_PASSWORD: 'password',
            };

            const config = loadConfigFromEnv(mockEnv);

            expect(config.authMode).toBe('web');
            expect(config.clientId).toBeUndefined();
            expect(config.clientSecret).toBeUndefined();
            expect(config.webUsername).toBe('admin');
            expect(config.webPassword).toBe('password');
        });

        it('should require web credentials in web auth mode', () => {
            mockEnv = {
                OMADA_BASE_URL: 'https://omada.example.com',
                OMADA_AUTH_MODE: 'web',
                OMADA_OMADAC_ID: 'test-omadac-id',
            };

            expect(() => loadConfigFromEnv(mockEnv)).toThrow('OMADA_WEB_USERNAME and OMADA_WEB_PASSWORD are required when OMADA_AUTH_MODE=web');
        });

        it('should parse OMADA_STRICT_SSL as true', () => {
            mockEnv.OMADA_STRICT_SSL = 'true';
            const config = loadConfigFromEnv(mockEnv);

            expect(config.strictSsl).toBe(true);
        });

        it('should parse OMADA_STRICT_SSL as false', () => {
            mockEnv.OMADA_STRICT_SSL = 'false';
            const config = loadConfigFromEnv(mockEnv);

            expect(config.strictSsl).toBe(false);
        });

        it('accepts an optional private CA path with certificate verification enabled', () => {
            expect(loadConfigFromEnv(mockEnv).caFile).toBeUndefined();
            expect(loadConfigFromEnv({ ...mockEnv, OMADA_CA_FILE: '/certs/controller-ca.pem' }).caFile).toBe('/certs/controller-ca.pem');
            expect(() => loadConfigFromEnv({ ...mockEnv, OMADA_CA_FILE: '  ' })).toThrow('OMADA_CA_FILE must be a non-empty path');
            expect(() => loadConfigFromEnv({ ...mockEnv, OMADA_CA_FILE: '/certs/controller-ca.pem', OMADA_STRICT_SSL: 'false' })).toThrow(
                'OMADA_CA_FILE requires OMADA_STRICT_SSL=true'
            );
        });

        it('should parse OMADA_TIMEOUT as number', () => {
            mockEnv.OMADA_TIMEOUT = '5000';
            const config = loadConfigFromEnv(mockEnv);

            expect(config.requestTimeout).toBe(5000);
        });

        it('should default OMADA_TIMEOUT to 30 seconds so a hung controller cannot stall a tool call', () => {
            delete mockEnv.OMADA_TIMEOUT;
            const config = loadConfigFromEnv(mockEnv);

            expect(config.requestTimeout).toBe(30000);
        });

        it('should accept valid log levels', () => {
            const logLevels: Array<'debug' | 'info' | 'warn' | 'error' | 'silent'> = ['debug', 'info', 'warn', 'error', 'silent'];

            for (const level of logLevels) {
                mockEnv.MCP_SERVER_LOG_LEVEL = level;
                const config = loadConfigFromEnv(mockEnv);
                expect(config.logLevel).toBe(level);
            }
        });

        it('should accept valid log formats', () => {
            const formats: Array<'plain' | 'json' | 'gcp-json'> = ['plain', 'json', 'gcp-json'];

            for (const format of formats) {
                mockEnv.MCP_SERVER_LOG_FORMAT = format;
                const config = loadConfigFromEnv(mockEnv);
                expect(config.logFormat).toBe(format);
            }
        });

        it('should parse MCP_SERVER_USE_HTTP as true', () => {
            mockEnv.MCP_SERVER_USE_HTTP = 'true';
            const config = loadConfigFromEnv(mockEnv);

            expect(config.useHttp).toBe(true);
        });

        it('should parse MCP_SERVER_USE_HTTP as false', () => {
            mockEnv.MCP_SERVER_USE_HTTP = 'false';
            const config = loadConfigFromEnv(mockEnv);

            expect(config.useHttp).toBe(false);
        });

        it('should parse MCP_SERVER_STATEFUL as true', () => {
            mockEnv.MCP_SERVER_STATEFUL = 'true';
            const config = loadConfigFromEnv(mockEnv);

            expect(config.stateful).toBe(true);
        });

        it('should parse MCP_SERVER_STATEFUL as false', () => {
            mockEnv.MCP_SERVER_STATEFUL = 'false';
            const config = loadConfigFromEnv(mockEnv);

            expect(config.stateful).toBe(false);
        });

        it('should parse MCP_HTTP_PORT as number', () => {
            mockEnv.MCP_HTTP_PORT = '8080';
            const config = loadConfigFromEnv(mockEnv);

            expect(config.httpPort).toBe(8080);
        });

        it.each(['3000ms', '3000.5', '0x100', 'Infinity', '', ' ', '0', '-1', '2147483648'])(
            'rejects malformed or out-of-range timeouts and ports: %s',
            (value) => {
                expect(() => loadConfigFromEnv({ ...mockEnv, OMADA_TIMEOUT: value })).toThrow('Invalid environment configuration');
                expect(() => loadConfigFromEnv({ ...mockEnv, MCP_HTTP_PORT: value })).toThrow('Invalid environment configuration');
            }
        );

        it('rejects ports outside the TCP range while allowing longer request timeouts', () => {
            expect(() => loadConfigFromEnv({ ...mockEnv, MCP_HTTP_PORT: '65536' })).toThrow('Invalid environment configuration');
            expect(loadConfigFromEnv({ ...mockEnv, OMADA_TIMEOUT: '65536' }).requestTimeout).toBe(65536);
        });

        it('should accept valid http transports', () => {
            mockEnv.MCP_HTTP_TRANSPORT = 'stream';
            let config = loadConfigFromEnv(mockEnv);
            expect(config.httpTransport).toBe('stream');

            mockEnv.MCP_HTTP_TRANSPORT = 'sse';
            config = loadConfigFromEnv(mockEnv);
            expect(config.httpTransport).toBe('sse');
        });

        it('should use default httpPath based on transport (stream)', () => {
            mockEnv.MCP_HTTP_TRANSPORT = 'stream';
            const config = loadConfigFromEnv(mockEnv);

            expect(config.httpPath).toBe('/mcp');
        });

        it('should use default httpPath based on transport (sse)', () => {
            mockEnv.MCP_HTTP_TRANSPORT = 'sse';
            const config = loadConfigFromEnv(mockEnv);

            expect(config.httpPath).toBe('/sse');
        });

        it('should override httpPath when explicitly set', () => {
            mockEnv.MCP_HTTP_TRANSPORT = 'stream';
            mockEnv.MCP_HTTP_PATH = '/custom-path';
            const config = loadConfigFromEnv(mockEnv);

            expect(config.httpPath).toBe('/custom-path');
        });

        it('should use default httpBindAddr', () => {
            const config = loadConfigFromEnv(mockEnv);

            expect(config.httpBindAddr).toBe('127.0.0.1');
        });

        it('should accept valid IPv4 bind address', () => {
            mockEnv.MCP_HTTP_BIND_ADDR = '192.168.1.1';
            const config = loadConfigFromEnv(mockEnv);

            expect(config.httpBindAddr).toBe('192.168.1.1');
        });

        it('should accept valid IPv6 bind address', () => {
            mockEnv.MCP_HTTP_BIND_ADDR = '::1';
            const config = loadConfigFromEnv(mockEnv);

            expect(config.httpBindAddr).toBe('::1');
        });

        it('should throw error for invalid bind address', () => {
            mockEnv.MCP_HTTP_BIND_ADDR = 'invalid-address';

            expect(() => loadConfigFromEnv(mockEnv)).toThrow('MCP_HTTP_BIND_ADDR must be a valid IPv4 or IPv6 address');
        });

        it('should parse MCP_HTTP_ENABLE_HEALTHCHECK as true', () => {
            mockEnv.MCP_HTTP_ENABLE_HEALTHCHECK = 'true';
            const config = loadConfigFromEnv(mockEnv);

            expect(config.httpEnableHealthcheck).toBe(true);
        });

        it('should parse MCP_HTTP_ENABLE_HEALTHCHECK as false', () => {
            mockEnv.MCP_HTTP_ENABLE_HEALTHCHECK = 'false';
            const config = loadConfigFromEnv(mockEnv);

            expect(config.httpEnableHealthcheck).toBe(false);
        });

        it('should accept custom healthcheck path', () => {
            mockEnv.MCP_HTTP_HEALTHCHECK_PATH = '/health';
            const config = loadConfigFromEnv(mockEnv);

            expect(config.httpHealthcheckPath).toBe('/health');
        });

        it('should parse MCP_HTTP_ALLOW_CORS as true', () => {
            mockEnv.MCP_HTTP_ALLOW_CORS = 'true';
            const config = loadConfigFromEnv(mockEnv);

            expect(config.httpAllowCors).toBe(true);
        });

        it('should parse MCP_HTTP_ALLOW_CORS as false', () => {
            mockEnv.MCP_HTTP_ALLOW_CORS = 'false';
            const config = loadConfigFromEnv(mockEnv);

            expect(config.httpAllowCors).toBe(false);
        });

        it('should use default allowed origins', () => {
            const config = loadConfigFromEnv(mockEnv);

            expect(config.httpAllowedOrigins).toEqual(['127.0.0.1', 'localhost']);
        });

        it('should parse comma-separated allowed origins', () => {
            mockEnv.MCP_HTTP_ALLOWED_ORIGINS = 'localhost, 127.0.0.1, example.com';
            const config = loadConfigFromEnv(mockEnv);

            expect(config.httpAllowedOrigins).toEqual(['localhost', '127.0.0.1', 'example.com']);
        });

        it('should handle wildcard in allowed origins', () => {
            mockEnv.MCP_HTTP_ALLOWED_ORIGINS = '*';
            const config = loadConfigFromEnv(mockEnv);

            expect(config.httpAllowedOrigins).toEqual([]);
            expect(loggerModule.logger.warn).toHaveBeenCalledWith(expect.stringContaining('Wildcard (*) origin allowed'));
        });

        it('should throw error for invalid origin', () => {
            mockEnv.MCP_HTTP_ALLOWED_ORIGINS = 'localhost, invalid_origin!';

            expect(() => loadConfigFromEnv(mockEnv)).toThrow('MCP_HTTP_ALLOWED_ORIGINS contains invalid origin');
        });

        it('should parse MCP_HTTP_NGROK_ENABLED as true', () => {
            mockEnv.MCP_HTTP_NGROK_ENABLED = 'true';
            const config = loadConfigFromEnv(mockEnv);

            expect(config.httpNgrokEnabled).toBe(true);
        });

        it('should parse MCP_HTTP_NGROK_ENABLED as false', () => {
            mockEnv.MCP_HTTP_NGROK_ENABLED = 'false';
            const config = loadConfigFromEnv(mockEnv);

            expect(config.httpNgrokEnabled).toBe(false);
        });

        it('should accept ngrok auth token', () => {
            mockEnv.MCP_HTTP_NGROK_AUTH_TOKEN = 'test-ngrok-token';
            const config = loadConfigFromEnv(mockEnv);

            expect(config.httpNgrokAuthToken).toBe('test-ngrok-token');
        });

        it('should load complete configuration with all fields', () => {
            mockEnv = {
                OMADA_BASE_URL: 'https://omada.example.com/',
                OMADA_AUTH_MODE: 'oauth',
                OMADA_CLIENT_ID: 'client-123',
                OMADA_CLIENT_SECRET: 'secret-456',
                OMADA_OMADAC_ID: 'omadac-789',
                OMADA_SITE_ID: 'site-abc',
                OMADA_STRICT_SSL: 'false',
                OMADA_TIMEOUT: '10000',
                MCP_SERVER_LOG_LEVEL: 'debug',
                MCP_SERVER_LOG_FORMAT: 'json',
                MCP_SERVER_USE_HTTP: 'true',
                MCP_SERVER_STATEFUL: 'true',
                MCP_HTTP_PORT: '9000',
                MCP_HTTP_TRANSPORT: 'sse',
                MCP_HTTP_BIND_ADDR: '0.0.0.0',
                MCP_HTTP_PATH: '/api/mcp',
                MCP_HTTP_ENABLE_HEALTHCHECK: 'true',
                MCP_HTTP_HEALTHCHECK_PATH: '/healthz',
                MCP_HTTP_ALLOW_CORS: 'true',
                MCP_HTTP_ALLOWED_ORIGINS: 'example.com, test.com',
                MCP_HTTP_NGROK_ENABLED: 'true',
                MCP_HTTP_NGROK_AUTH_TOKEN: 'ngrok-token-xyz',
            };

            const config = loadConfigFromEnv(mockEnv);

            expect(config).toEqual({
                baseUrl: 'https://omada.example.com',
                authMode: 'oauth',
                clientId: 'client-123',
                clientSecret: 'secret-456',
                omadacId: 'omadac-789',
                siteId: 'site-abc',
                webUsername: undefined,
                webPassword: undefined,
                strictSsl: false,
                caFile: undefined,
                apiSpec: 'bundled',
                mspId: undefined,
                authId: undefined,
                transferDirectory: undefined,
                maxTransferBytes: 16 * 1024 * 1024,
                requestTimeout: 10000,
                logLevel: 'debug',
                logFormat: 'json',
                useHttp: true,
                stateful: true,
                toolProfile: 'full',
                catalogMode: 'standard',
                toolCategories: undefined,
                httpPort: 9000,
                httpTransport: 'sse',
                httpBindAddr: '0.0.0.0',
                httpPath: '/api/mcp',
                httpEnableHealthcheck: true,
                httpHealthcheckPath: '/healthz',
                httpAllowCors: true,
                httpAllowedOrigins: ['example.com', 'test.com'],
                httpNgrokEnabled: true,
                httpNgrokAuthToken: 'ngrok-token-xyz',
                httpMaxSessions: 100,
                httpSessionIdleTimeoutMs: 1_800_000,
            });
        });
    });
});
