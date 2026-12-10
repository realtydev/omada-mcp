import { z } from 'zod';

export const apMacSchema = z
    .string()
    .regex(/^(?:[0-9a-f]{12}|(?:[0-9a-f]{2}:){5}[0-9a-f]{2}|(?:[0-9a-f]{2}-){5}[0-9a-f]{2})$/i, 'Expected an AP MAC address')
    .transform((mac) => mac.replace(/[:-]/g, '').toUpperCase().match(/../g)!.join('-'));
