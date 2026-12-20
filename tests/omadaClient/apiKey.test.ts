import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfigFromEnv } from '../../src/config.js';
import { createSharedOmadaSession, OmadaClient } from '../../src/omadaClient/index.js';
import { RequestHandler } from '../../src/omadaClient/request.js';
import { collectCredentials, inspectSetup } from '../../src/runtime/onboarding.js';
import { logger } from '../../src/utils/logger.js';

const key = 'AK-example-test-key';
const env = {
    OMADA_BASE_URL: 'https://controller.example.com',
    OMADA_AUTH_MODE: 'api-key',
    OMADA_OMADAC_ID: 'controller',
    OMADA_OPENAPI_API_KEY: key,
};
const path = '/openapi/v1/controller/sites';
function fixture() {
    const session = createSharedOmadaSession(loadConfigFromEnv(env));
    const request = vi.spyOn(session.http, 'request').mockResolvedValue({ status: 200, data: { errorCode: 0 } });
    return { request, handler: new RequestHandler(session.http, session.auth) };
}

describe('static Open API key authentication', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('requires explicit opt-in and excludes the key in OAuth mode', () => {
        const oauth = loadConfigFromEnv({ ...env, OMADA_AUTH_MODE: undefined, OMADA_CLIENT_ID: 'id', OMADA_CLIENT_SECRET: 'secret' });
        expect(oauth.authMode).toBe('oauth');
        expect(oauth.openApiKey).toBeUndefined();
        expect(loadConfigFromEnv(env)).toMatchObject({ authMode: 'api-key', openApiKey: key });
    });

    it.each([undefined, '', 'AK-', 'Bearer AK-invalid', 'AK-invalid\r\nheader: value'])('rejects missing or malformed keys', (value) => {
        expect(() => loadConfigFromEnv({ ...env, OMADA_OPENAPI_API_KEY: value })).toThrow(/OMADA_OPENAPI_API_KEY/);
    });

    it('collects the key with hidden input and keeps reports free of credentials', async () => {
        const answers = ['api-key', env.OMADA_BASE_URL, env.OMADA_OMADAC_ID, key, '', '', ''];
        const ask = vi.fn(() => Promise.resolve(answers.shift()!));
        const values = await collectCredentials(ask);
        expect(ask.mock.calls[3]).toEqual([expect.any(String), true]);
        expect(values).toMatchObject(env);
        const report = await inspectSetup(values, false, () => {
            throw new Error(key);
        });
        expect(report).toMatchObject({ authentication: 'api-key' });
        expect(JSON.stringify(report)).not.toContain(key);
    });

    it('sends the key directly on Open API calls without sharing it with the internal web session', async () => {
        const config = loadConfigFromEnv({ ...env, OMADA_WEB_USERNAME: 'user', OMADA_WEB_PASSWORD: 'password' });
        const session = createSharedOmadaSession(config);
        const calls: string[] = [];
        session.http.defaults.adapter = (request) => {
            calls.push(request.url ?? '');
            expect(request.method).toBe('get');
            expect(request.baseURL).toBe(env.OMADA_BASE_URL);
            expect(request.headers.get('authorization')).toBe(`Bearer ${key}`);
            expect(request.maxRedirects).toBe(0);
            return Promise.resolve({
                config: request,
                status: 200,
                statusText: 'OK',
                headers: {},
                data: { errorCode: 0, result: { totalRows: 1, data: [{ siteId: 'test-site' }] } },
            });
        };
        const client = new OmadaClient(config, session);
        await expect(client.listSites()).resolves.toEqual([{ siteId: 'test-site' }]);
        expect(calls).toEqual([path]);
        expect(session.internalAuth).toBeDefined();
        expect(JSON.stringify(session.http.defaults.headers)).not.toContain(key);
    });

    it('rejects absolute URLs, controller overrides and non-Open-API paths', async () => {
        const { request, handler } = fixture();
        for (const config of [
            { url: 'https://other.example.com/openapi/' },
            { url: '//other.example.com/' },
            { url: path, baseURL: 'https://other.example.com' },
            { url: '/api/v2/login' },
        ]) {
            await expect(handler.request(config)).rejects.toThrow('configured controller');
        }
        expect(request).not.toHaveBeenCalled();
    });

    it('does not replay a rejected request or expose the key echoed by the controller', async () => {
        const { request, handler } = fixture();
        const log = vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
        request.mockResolvedValueOnce({ status: 200, data: { errorCode: -44212, msg: `Token expired: ${key}` } });
        const data = await handler.post(path, {});
        expect(data).toMatchObject({ errorCode: -44212, msg: 'Token expired: [redacted]' });
        expect(JSON.stringify(log.mock.calls)).not.toContain(key);
        expect(request).toHaveBeenCalledTimes(1);
    });

    it('does not retry a 401 with the same static key', async () => {
        const { request, handler } = fixture();
        request.mockRejectedValueOnce(
            Object.assign(new Error('Unauthorized'), { isAxiosError: true, response: { status: 401, data: { msg: key } } })
        );
        await expect(handler.get(path)).rejects.toThrow(/HTTP 401.*\[redacted\]/);
        expect(request).toHaveBeenCalledTimes(1);
    });
});
