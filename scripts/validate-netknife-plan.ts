import { readFile, stat } from 'node:fs/promises';
import { maxNetknifePlanBytes, parseNetknifePlan } from '../src/utils/netknife-plan.js';

const file = process.argv[2];
if (!file || process.argv.length !== 3) {
    console.error('Usage: tsx scripts/validate-netknife-plan.ts <plan.json>');
    process.exitCode = 2;
} else {
    try {
        const metadata = await stat(file);
        if (!metadata.isFile() || metadata.size > maxNetknifePlanBytes) throw new Error('Provide a plan file of at most 1 MiB.');
        const { plan, warnings } = parseNetknifePlan(await readFile(file, 'utf8'));
        console.log(`Valid ${plan.format} plan for ${plan.aps.length} APs.`);
        for (const warning of [...warnings, ...(plan.warnings ?? [])]) {
            console.log(typeof warning === 'string' ? warning : (warning.text ?? warning.reason ?? warning.code ?? 'Planner advisory'));
        }
        for (const field of ['unmanaged', 'unchanged'] as const) {
            const entries = plan[field] ?? [];
            if (entries.length) console.log(`${field}: ${entries.length} APs`);
        }
    } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
    }
}
