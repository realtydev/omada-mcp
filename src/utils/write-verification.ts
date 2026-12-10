import axios from 'axios';

export interface WriteVerification<T> {
    status: 'verified' | 'mismatch' | 'unknown';
    attempts: number;
    observed?: T;
    message?: string;
}

export function isDefiniteWriteRejection(error: unknown): boolean {
    const status =
        axios.isAxiosError(error) && error.response
            ? error.response.status
            : error instanceof Error && 'status' in error && typeof error.status === 'number'
              ? error.status
              : Number((error instanceof Error ? error.message : '').match(/HTTP\s+(\d{3})/)?.[1]);
    return status >= 400 && status < 500 && status !== 408;
}

/** Re-read state after a mutation without replaying the mutation itself. */
export async function verifyWrite<T>(read: () => Promise<T>, matches: (value: T) => boolean): Promise<WriteVerification<T>> {
    let observed: T | undefined;
    let readFailed = false;
    let message: string | undefined;
    for (let attempt = 1; attempt <= 3; attempt++) {
        try {
            observed = await read();
            if (matches(observed)) {
                return { status: 'verified', attempts: attempt, observed };
            }
        } catch (error) {
            readFailed = true;
            message = error instanceof Error ? error.message : String(error);
        }
        if (attempt < 3) {
            await new Promise((resolve) => setTimeout(resolve, 250));
        }
    }
    return { status: readFailed ? 'unknown' : 'mismatch', attempts: 3, observed, message };
}
