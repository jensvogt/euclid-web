import {HttpErrorResponse} from '@angular/common/http';

/**
 * A refusal, with the status still readable on it.
 *
 * The message is what reaches the snackbar, and the status is what a caller decides by: a part of a
 * transfer is worth sending again when the server was briefly unwell and never when it has said the
 * request itself is wrong, and a login refused for want of an emailed code is a different thing from one
 * refused for the password - see the login card.
 *
 * In a file of its own rather than beside the service that throws it, because the login does not go
 * through that service: `eam:login` carries no credentials, so {@link
 * import("./euclid-session.service.js").EuclidSessionService} posts it itself - and it would be a cycle
 * for the session service to import from the HTTP service, which imports the session service to sign
 * everything else.
 */
export class EuclidError extends Error {
    constructor(message: string, readonly status: number) {
        super(message);
        this.name = 'EuclidError';
    }
}

/** Whether this is the kind of failure that sending the same request again might get past. */
export function isTransient(error: unknown): boolean {
    return error instanceof EuclidError && (error.status >= 500 || error.status === 0);
}

/** Whether the server refused the credentials rather than the request. */
export function isUnauthorized(error: unknown): boolean {
    return error instanceof EuclidError && error.status === 401;
}

/**
 * The server's own reason for refusing, rather than Angular's description of the status code.
 *
 * euclid answers a refusal with `{"error": "..."}`, and that sentence is the only thing that says which
 * of the several things that can go wrong actually did - so it is what reaches the snackbar.
 */
export function euclidError(target: string, action: string, error: HttpErrorResponse): EuclidError {
    const reason = typeof error.error?.error === 'string' ? error.error.error : error.message;
    return new EuclidError(`${target}:${action} failed (${error.status}): ${reason}`, error.status);
}
