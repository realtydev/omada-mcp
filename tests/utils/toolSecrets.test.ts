import { describe, expect, it, vi } from 'vitest';
import { InternalRequestHandler } from '../../src/omadaClient/internalRequest.js';
import { RequestHandler } from '../../src/omadaClient/request.js';
import { safeSerialize, structuredResult, toToolResult } from '../../src/server/common.js';
import { assertSafeWrite, redactToolOutput } from '../../src/utils/toolSecrets.js';

describe('tool response credentials', () => {
    it('masks both representations without changing the controller snapshot or ordinary identifiers', () => {
        const ssid = { clientId: 'client', pskSetting: { securityKey: 'private-value', versionPsk: 3 }, passwordType: 'manual' };
        const result = structuredResult({ ssid, nested: [ssid] });
        const safe = { ...ssid, pskSetting: { securityKey: '[redacted]', versionPsk: 3 } };
        expect(result.structuredContent).toEqual({ ssid: safe, nested: [safe] });
        expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(result.structuredContent, null, 2) }]);
        expect(JSON.stringify(toToolResult(ssid))).not.toContain('private-value');
        expect(ssid.pskSetting.securityKey).toBe('private-value');
    });

    it.each([
        'radiusPwd',
        'communityString',
        'passphrase',
        'pre_shared_key',
        'privateKey',
        'accessToken',
        'api-key',
        'authCode',
        'accountPassword',
        'secretKey',
        'imbPass',
        'clientSecret',
        'psk',
        'deviceKey',
        'encryptionPsk',
    ])('masks %s in results and logs', (key) => {
        const payload = { [key]: 'sensitive-value' };
        expect(redactToolOutput(payload)).toEqual({ [key]: '[redacted]' });
        expect(safeSerialize(payload)).not.toContain('sensitive-value');
    });

    it('retains schema, non-secret fields, empty values and capability status', () => {
        const payload = {
            properties: { password: { type: 'string', description: 'Password' }, versionPsk: { anyOf: [{ type: 'number', const: 1 }] } },
            ssidEvidence: { securityKey: 'present' },
            publicKey: 'public',
            privateKeyFileName: 'file.pem',
            password: '',
            ppsk: true,
            key: 'LOGIN_OK',
        };
        expect(redactToolOutput(payload)).toEqual(payload);
    });

    it('masks encoded JSON, credential maps, PEM and keys with special names', () => {
        const data = JSON.parse('{"__proto__":{"password":"private-value"}}');
        data.secrets = { entries: ['private-value'] };
        data.raw = '-----BEGIN PRIVATE KEY-----private-value';
        const text = JSON.stringify(data);
        expect(JSON.stringify(toToolResult(text))).not.toContain('private-value');
        expect(JSON.stringify(redactToolOutput(data))).toContain('__proto__');
        expect(redactToolOutput(' [ 1, 2 ] ')).toBe(' [ 1, 2 ] ');
    });
});

describe('masked write guard', () => {
    it('rejects masks before authenticating to either controller API and leaves reads intact', async () => {
        const http = { defaults: {}, request: vi.fn() };
        const auth = { getAuthHeaders: vi.fn() };
        const api = new RequestHandler(http as never, auth as never);
        const internal = new InternalRequestHandler(http as never, auth as never, 'controller');
        await expect(api.request({ method: 'PATCH', data: { keys: [{ field: '[REDACTED]' }] } })).rejects.toThrow('Request not sent');
        await expect(api.delete('/example', { secret: '********' })).rejects.toThrow('Request not sent');
        await expect(internal.put('/example', { password: ' [redacted] ' })).rejects.toThrow('Request not sent');
        expect(auth.getAuthHeaders).not.toHaveBeenCalled();
        expect(http.request).not.toHaveBeenCalled();
        auth.getAuthHeaders.mockResolvedValue({});
        const data = { errorCode: 0, result: { password: 'private-value' } };
        http.request.mockResolvedValue({ status: 200, data });
        expect(await api.get('/example', { name: '[redacted]' })).toEqual(data);
    });
    it('checks JSON and form fields while permitting ordinary wildcards and binary files', () => {
        const data = new FormData();
        data.append('file', new Blob(['[redacted]']));
        data.append('pattern', '*');
        expect(() => assertSafeWrite({ method: 'POST', data })).not.toThrow();
        data.append('settings', '{"password":"****"}');
        expect(() => assertSafeWrite({ method: 'POST', data })).toThrow('Request not sent');
    });
});
