import { z } from 'zod';
import { createPaginationSchema } from '../utils/pagination-schema.js';

const windowInput = z
    .object({
        siteId: z.string().min(1).optional(),
        hours: z.number().int().min(1).max(168).default(24),
        end: z.number().int().nonnegative().optional().describe('Epoch ms, default now.'),
    })
    .strict();
const mac = z
    .string()
    .regex(/^(?:[a-f0-9]{12}|(?:[a-f0-9]{2}[:-]){5}[a-f0-9]{2})$/i)
    .optional();
const { page, pageSize } = createPaginationSchema(50, 100, 10000);
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true };

export { annotations, mac, page, pageSize, windowInput };
