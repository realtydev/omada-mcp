import { readFileSync } from 'node:fs';

interface Permission {
    parts: string[];
    names: string[];
}
const roles = new Map<string, Permission[]>();

// Index only trusted bundled documentation, on the first refusal. Never echo controller-supplied HTML.
function indexPermissions() {
    const { paths } = JSON.parse(readFileSync(new URL('../../docs/openapi/00-all.json', import.meta.url), 'utf8'));
    for (const [path, methods] of Object.entries(paths as Record<string, Record<string, { description?: string }>>)) {
        const parts = path.split('/');
        for (const [method, operation] of Object.entries(methods)) {
            const block = operation.description?.split('one of the permissions:')[1]?.split('<br/><br/>')[0];
            const names = block
                ?.split('<br/>')
                .map((v) => v.trim())
                .filter((v) => /^[\w /()-]{1,96}$/.test(v));
            if (!names?.length) continue;
            const key = method.toUpperCase() + parts.length;
            const group = roles.get(key) ?? [];
            group.push({ parts, names });
            roles.set(key, group);
        }
    }
    for (const group of roles.values())
        group.sort((a, b) => a.parts.filter((v) => v.startsWith('{')).length - b.parts.filter((v) => v.startsWith('{')).length);
}

export function controllerHint(method: string, url: string, code: unknown, message: unknown, status?: number, staticKey = false): string {
    if (staticKey && code === -44112) return ' Check the static API key and controller version. Static keys require Omada 6.4 or later.';
    if (
        status !== 403 &&
        code !== -1505 &&
        code !== -1005 &&
        !/permission denied|no permission|does not have permission|operation forbidden/i.test(String(message))
    )
        return '';
    const parts = url.split('?')[0].split('/');
    if (!roles.size) {
        try {
            indexPermissions();
        } catch {
            return ' Controller access denied. Check the app role and site access.';
        }
    }
    const match = roles.get(method + parts.length)?.find((entry) => entry.parts.every((part, i) => part.startsWith('{') || part === parts[i]));
    let names = match?.names.join(' or ');
    if (method === 'POST' && /\/gateways\/[^/]+\/(speed-test|speedTest)$/.test(url))
        names = 'Site Dashboard Manager Modify (6.3) or Site Dashboard Page Modify (6.5)';
    if (method === 'GET' && /\/sites\/[^/]+\/devices$/.test(url)) names = 'Site Device Manager View Only (6.3) or Site Devices Page View Only (6.5)';
    if (method === 'GET' && /\/sites$/.test(url)) names = 'Global Dashboard Page View Only (6.5)';
    return ' Controller access denied.' + (names ? ' Check permission: ' + names + '.' : ' Check the app role and site access.');
}

export function missingRoute(error: unknown): boolean {
    const e = error as { status?: number; errorCode?: number; message?: string } | undefined;
    if (
        e?.errorCode === -1005 ||
        e?.errorCode === -1505 ||
        e?.status === 403 ||
        e?.status === 401 ||
        /permission|access denied|forbidden/i.test(e?.message ?? '')
    )
        return false;
    return e?.status === 404 || e?.status === 405 || e?.errorCode === -1600;
}

/** Only switch contracts for a positively missing route. Do not retry refusals or uncertain failures. */
export async function compatibleRead<T>(first: () => Promise<T>, alternate: () => Promise<T>): Promise<T> {
    try {
        return await first();
    } catch (error) {
        if (!missingRoute(error)) throw error;
        return await alternate();
    }
}
