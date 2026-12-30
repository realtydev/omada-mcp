import { z } from 'zod';

/** The MCP schema already advertises the page bounds and defaults. */
export function createPaginationSchema(defaultPageSize = 10, maxPageSize = 1000, maxPage?: number) {
    const page = z.number().int().min(1);
    return {
        page: (maxPage === undefined ? page : page.max(maxPage)).default(1),
        pageSize: z.number().int().min(1).max(maxPageSize).default(defaultPageSize),
    };
}

/**
 * Type representing the pagination parameters shape.
 */
export interface PaginationParams {
    page: number;
    pageSize: number;
}
