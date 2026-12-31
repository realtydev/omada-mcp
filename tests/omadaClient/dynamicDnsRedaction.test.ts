import { inspect } from 'node:util';
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { InternalRequestHandler } from '../../src/omadaClient/internalRequest.js';
import { NetworkOperations } from '../../src/omadaClient/network.js';
import { logger } from '../../src/utils/logger.js';

const username = 'dummy-ddns-username';
const password = 'dummy-ddns-password';
const host = 'ddns.example.com';
const updateUrl = `https://${host}/update?user=${username}&pass=${password}`;
const row = { id: 'ddns-1', service: 4, status: 'OK', domainName: 'device.example.net', ip: '192.0.2.10', username, password, updateUrl };
const success = (rows: unknown[]) => ({ status: 200, data: { errorCode: 0, msg: 'Success.', result: { data: rows, totalRows: rows.length } } });

/** Uses the real internal request handler and Axios instance; only the HTTP adapter and session are mocked. */
function setup(...responses: { status: number; data: unknown }[]) {
    const spies = (['debug', 'info', 'warn', 'error'] as const).map((level) => vi.spyOn(logger, level).mockImplementation(() => undefined));
    const adapter = vi.fn((config: InternalAxiosRequestConfig) => {
        const { status, data } = responses[Math.min(adapter.mock.calls.length, responses.length) - 1];
        const response = { status, statusText: '', headers: { 'content-type': 'application/json' }, config, data: structuredClone(data) };
        return status < 400
            ? Promise.resolve(response)
            : Promise.reject(new AxiosError(`Request failed with status code ${status}`, undefined, config, undefined, response));
    });
    const auth = { getAuthHeaders: vi.fn().mockResolvedValue({ 'Csrf-Token': 'csrf' }), clearSession: vi.fn() };
    const network = new NetworkOperations({} as never, { resolveSiteId: () => 'site' } as never, (path) => path);
    network.setInternalRequest(new InternalRequestHandler(axios.create({ adapter }), auth as never, 'controller'));
    const logs = () => spies.flatMap((spy) => spy.mock.calls);
    return { adapter, auth, logs, list: () => network.listDynamicDns('site') };
}

function expectNoCredentials(value: unknown) {
    const text = inspect(value, { depth: null, showHidden: true });
    for (const secret of [username, password, host]) expect(text).not.toContain(secret);
}

describe('listDynamicDns credential handling', () => {
    afterEach(() => vi.restoreAllMocks());

    it('should keep account details out of results and logs', async () => {
        const { list, logs } = setup(success([row]));

        const result = await list();

        expect(result).toMatchObject([{ id: 'ddns-1', status: 'OK' }]);
        expectNoCredentials(result);
        expect(logs().map(([message]) => message)).toContain('Internal API response payload');
        expectNoCredentials(logs());
    });

    it('should keep credentials echoed in the provider reply out of results and logs', async () => {
        const { list, logs } = setup(success([{ ...row, status: `badauth for ${updateUrl}` }]));

        const result = await list();

        expect(result).toMatchObject([{ status: 'unrecognized response' }]);
        expectNoCredentials(result);
        expectNoCredentials(logs());
    });

    it.each([200, 400, 500])('should keep credentials echoed in an HTTP %i controller error out of errors and logs', async (status) => {
        const { list, logs } = setup({ status, data: { errorCode: -1, msg: `Rejected ${updateUrl}`, result: { data: [row] } } });

        const error = await list().catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toContain('errorCode: -1');
        expectNoCredentials(error);
        expectNoCredentials(logs());
    });

    it('should withhold the message of an HTTP 500 response that reports errorCode 0', async () => {
        const { list, logs } = setup({ status: 500, data: { errorCode: 0, msg: `Rejected ${updateUrl}`, result: { data: [row] } } });

        const error = await list().catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(Error);
        expect(error).toMatchObject({ status: 500, message: expect.stringContaining('(HTTP 500) (errorCode: 0)') });
        expectNoCredentials(error);
        expect(logs().map(([message]) => message)).toContain('Internal API request failed');
        expectNoCredentials(logs());
    });

    it.each([200, 400])('should still recognize an expired session from an HTTP %i message', async (status) => {
        const { adapter, auth, list, logs } = setup({ status, data: { errorCode: -1, msg: `Session expired for ${username}` } }, success([row]));

        await expect(list()).resolves.toHaveLength(1);

        expect(auth.clearSession).toHaveBeenCalledOnce();
        expect(adapter).toHaveBeenCalledTimes(2);
        expectNoCredentials(logs());
    });
});
