import { describe, expect, it, vi } from 'vitest';
import { checkAdvisories, recordApproval, verifyApproval } from '../../scripts/release-preflight.mjs';

const tag = 'v2.3.4';
const admin = 'HTTP/2.0 200 OK\r\nX-Oauth-Scopes: repo, workflow\r\n\r\ntrue\n';
const patched = { patched_versions: '2.3.4' };
const draft = { state: 'draft', vulnerabilities: [patched] };

function github(pages: unknown, access = admin) {
    return vi.fn().mockReturnValueOnce(access).mockReturnValueOnce(JSON.stringify(pages));
}

describe('private advisory review', () => {
    it('checks every page and allows empty, published and closed reports', () => {
        const gh = github([[{ state: 'published' }], [{ state: 'closed' }]]);
        expect(() => checkAdvisories(undefined, gh)).not.toThrow();
        expect(gh.mock.calls[1]).toEqual(expect.arrayContaining(['--paginate', '--slurp']));
        expect(() => checkAdvisories(tag, github([[]]))).not.toThrow();
    });

    it.each([admin.replace('true', 'false'), admin.replace('repo', 'public_repo'), 'true\n'])('requires admin access and private scope', (access) => {
        expect(() => checkAdvisories(tag, github([[]], access))).toThrow();
    });

    it('allows drafts only when every affected package names the exact release', () => {
        expect(() => checkAdvisories(tag, github([[draft]]))).not.toThrow();
        expect(() => checkAdvisories(undefined, github([[draft]]))).toThrow();
        expect(() => checkAdvisories('v2.3.40', github([[draft]]))).toThrow();
        for (const vulnerabilities of [[], [patched, { patched_versions: null }], [patched, { patched_versions: '2.3.40' }]]) {
            expect(() => checkAdvisories(tag, github([[{ state: 'draft', vulnerabilities }]]))).toThrow();
        }
    });

    it('blocks triage on a later page even if a fixed version is listed', () => {
        const gh = github([[draft], [{ ...draft, state: 'triage' }]]);
        expect(() => checkAdvisories(tag, gh)).toThrow();
    });

    it('fails closed on incomplete responses and keeps API errors private', () => {
        for (const pages of [[], {}, [null], [[{ state: 'unknown' }]]]) {
            expect(() => checkAdvisories(tag, github(pages))).toThrow();
        }
        const gh = vi
            .fn()
            .mockReturnValueOnce(admin)
            .mockImplementationOnce(() => {
                throw new Error('sensitive response body');
            });
        expect(() => checkAdvisories(tag, gh)).toThrow(expect.objectContaining({ message: expect.not.stringContaining('sensitive response body') }));
    });
});

describe('release approval', () => {
    const now = 1_800_000_000_000;
    const sha = 'a'.repeat(40);
    const env = {
        GITHUB_REPOSITORY: 'realtydev/omada-mcp',
        GITHUB_REF: `refs/tags/${tag}`,
        GITHUB_SHA: sha,
        RELEASE_PREFLIGHT: `${sha} ${tag} ${now}`,
    };

    it('keeps branch image approvals separate from release tags', () => {
        const image = { ...env, GITHUB_REF: 'refs/heads/main', RELEASE_PREFLIGHT: `${sha} image ${now}` };
        expect(() => verifyApproval(env, now + 1000)).not.toThrow();
        expect(() => verifyApproval(image, now)).not.toThrow();
        expect(() => verifyApproval({ ...env, RELEASE_PREFLIGHT: image.RELEASE_PREFLIGHT }, now)).toThrow();
        expect(() => verifyApproval({ ...image, RELEASE_PREFLIGHT: env.RELEASE_PREFLIGHT }, now)).toThrow();
    });

    it('only records a commit, target and time after a successful private check', () => {
        const gh = github([[{ ...draft, description: 'private report' }]]);
        recordApproval(sha, tag, gh);
        const approval = gh.mock.calls[2].at(-1);
        expect(gh.mock.calls[2]).toEqual(['variable', 'set', 'RELEASE_PREFLIGHT', '--repo', env.GITHUB_REPOSITORY, '--body', approval]);
        expect(approval).toMatch(new RegExp(`^${sha} ${tag} [0-9]{13}$`));
        expect(() => verifyApproval({ ...env, RELEASE_PREFLIGHT: approval })).not.toThrow();
        const blocked = github([[{ state: 'triage' }]]);
        expect(() => recordApproval(sha, tag, blocked)).toThrow();
        expect(blocked).toHaveBeenCalledTimes(2);
    });

    it.each([
        { GITHUB_REPOSITORY: 'other/omada-mcp' },
        { GITHUB_REF: 'refs/tags/v2.3.40' },
        { GITHUB_SHA: 'b'.repeat(40) },
        { RELEASE_PREFLIGHT: undefined },
        { RELEASE_PREFLIGHT: `${sha} ${tag} invalid` },
        { RELEASE_PREFLIGHT: `${sha} ${tag} ${now + 1}` },
        { RELEASE_PREFLIGHT: `${sha} ${tag} ${now - 31 * 60_000}` },
    ])('rejects a missing, stale or mismatched approval %o', (change) => {
        expect(() => verifyApproval({ ...env, ...change }, now)).toThrow();
    });
});
