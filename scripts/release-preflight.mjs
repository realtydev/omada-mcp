// Private GitHub calls run on the maintainer's machine. Actions only sees a commit, target and time.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const repo = 'realtydev/omada-mcp';
const tagPattern = /^v\d+\.\d+\.\d+(?:-[\w.-]+)?$/;
const lifetime = 30 * 60 * 1000;

function gh(...args) {
    return execFileSync('gh', args, {
        env: { ...process.env, GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
        timeout: 60_000,
        maxBuffer: 32 * 1024 * 1024,
    });
}

export function checkAdvisories(tag, github = gh) {
    let pages;
    try {
        // Public-only credentials can get HTTP 200 and an empty list. Require both admin access
        // and a demonstrable OAuth scope before trusting an empty response.
        const access = github('api', '--include', `repos/${repo}`, '--jq', '.permissions.admin');
        const [headers, admin] = access.split(/\r?\n\r?\n/);
        const scopes = headers
            .match(/^x-oauth-scopes: *(.+)$/im)?.[1]
            .split(',')
            .map((scope) => scope.trim());
        const canRead = scopes?.includes('repo') || scopes?.includes('repository_advisories:read');
        if (!/^HTTP\/\S+ 200\b/.test(headers) || admin?.trim() !== 'true' || !canRead) throw new Error();

        pages = JSON.parse(github('api', '--paginate', '--slurp', `repos/${repo}/security-advisories?per_page=100`));
        if (!Array.isArray(pages) || !pages.length || !pages.every(Array.isArray)) throw new Error();
    } catch {
        // Never echo a failed command's stdout, stderr or response body.
        throw new Error('Cannot verify private advisories. Check GitHub CLI connectivity, repository admin access and OAuth scopes.');
    }

    // A coordinated fix must be releasable while its advisory is still private.
    const version = tagPattern.test(tag) ? tag.slice(1) : undefined;
    for (const report of pages.flat()) {
        if (report?.state === 'published' || report?.state === 'closed') continue;
        const packages = report?.vulnerabilities;
        const coordinated =
            report?.state === 'draft' &&
            version &&
            Array.isArray(packages) &&
            packages.length > 0 &&
            packages.every((entry) => entry?.patched_versions === version);
        if (!coordinated) throw new Error(`Release blocked. Review outstanding reports privately at https://github.com/${repo}/security/advisories.`);
    }
}

export function recordApproval(sha, target, github = gh) {
    checkAdvisories(target, github);
    try {
        github('variable', 'set', 'RELEASE_PREFLIGHT', '--repo', repo, '--body', `${sha} ${target} ${Date.now()}`);
    } catch {
        throw new Error('Could not record the release preflight. Check GitHub Actions variable write access.');
    }
}

export function verifyApproval(env, now = Date.now()) {
    const { GITHUB_REPOSITORY, GITHUB_SHA, GITHUB_REF, RELEASE_PREFLIGHT } = env;
    const [sha, target, timestamp, extra] = (RELEASE_PREFLIGHT ?? '').split(' ');
    const refMatches = target === 'image' ? GITHUB_REF?.startsWith('refs/heads/') : tagPattern.test(target) && GITHUB_REF === `refs/tags/${target}`;
    const age = now - Number(timestamp);
    if (
        GITHUB_REPOSITORY !== repo ||
        !/^[a-f0-9]{40}$/.test(sha) ||
        sha !== GITHUB_SHA ||
        !refMatches ||
        extra !== undefined ||
        !Number.isSafeInteger(age) ||
        age < 0 ||
        age > lifetime
    )
        throw new Error('Missing, mismatched or expired release preflight. Run yarn release:authorize for this commit and target.');
}

function main([command, target, ...extra]) {
    if (command === 'verify') return verifyApproval(process.env);
    if (extra.length || (target !== undefined && !tagPattern.test(target) && !(command === 'authorize' && target === 'image')))
        throw new Error('Expected a release tag such as vX.Y.Z.');
    if (command === 'advisories') {
        checkAdvisories(target);
        return console.log('Private advisory check passed.');
    }
    if (command !== 'check' && !(command === 'authorize' && target)) throw new Error('Specify a release tag or image to authorize.');

    const tag = target === 'image' ? undefined : target;
    const notes = execFileSync(process.execPath, ['scripts/check-release.mjs', ...(tag ? [tag] : [])], { encoding: 'utf8' });
    if (command === 'check') {
        if (tag) checkAdvisories(tag);
        return process.stdout.write(notes);
    }

    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    if (execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }))
        throw new Error('Authorize from a clean checkout of the release commit.');
    recordApproval(sha, target);
    console.log(`Authorized ${target} at ${sha} for 30 minutes.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        main(process.argv.slice(2));
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
