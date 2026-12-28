import { z } from 'zod';

/** The MCP schema already advertises the page bounds and defaults. */
export function createPaginationSchema(defaultPageSize = 10) {
    return {
        page: z.number().int().min(1).default(1),
        pageSize: z.number().int().min(1).max(1000).default(defaultPageSize),
    };
}

/**
 * Type representing the pagination parameters shape.
 */
export interface PaginationParams {
    page: number;
    pageSize: number;
}
