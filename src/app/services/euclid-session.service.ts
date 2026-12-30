import {Injectable} from '@angular/core';
import {HttpClient, HttpErrorResponse, HttpHeaders} from '@angular/common/http';
import {BehaviorSubject, catchError, map, Observable, throwError} from 'rxjs';

import {environment} from '../../environments/environment';
import {euclidError} from './euclid-error';

/**
 * What a euclid login produces, in the shape this UI keeps it.
 *
 * The same fields `~/.euclid/credentials` holds for euclid-cli, euclid-ndk, euclid-jdk and
 * euclid-pdk, minus `secretAccessKey`: a browser cannot use it. See {@link EuclidSessionService} for
 * why.
 */
export interface EuclidSession {
    token: string;
    userId: string;
    accountId: string;
    region: string;
    accessKeyId: string;
    isAdmin: boolean;
    namespace: string;
}

/** The shape `eam:login` answers with. */
interface LoginResponse {
    token?: string;
    accessKeyId?: string;
    secretAccessKey?: string;
    isAdmin?: boolean;
    metadata?: { user?: string; accountId?: string; region?: string };
}

const SESSION_KEY = 'euclid.session';

/**
 * The logged-in session: the bearer token and the identity every request is made under.
 *
 * **Why a bearer token and not a signature.** euclid accepts either - `HttpActionServer::Authenticate`
 * takes a SigV4 or RFC 9421 signature, or an `Authorization: Bearer` token, for every action - and this
 * chooses the token. Not for want of credentials: `eam:login` answers with an `accessKeyId` and a
 * `secretAccessKey`, and {@link LoginResponse} declares both. The secret is dropped rather than stored.
 *
 * Three things decide it, and none of them is that a browser cannot sign:
 *
 * 1. *The secret would have to live here.* A signing key in `sessionStorage` is a credential an XSS can
 *    take and use from anywhere until somebody revokes the key; a token expires on its own. That is the
 *    trade, and it is the part that is a decision rather than a task.
 * 2. *The signature covers what a proxy rewrites.* RFC 9421's covered components are fixed and include
 *    `@path` and `@authority`. This UI posts to a same-origin `/euclid/` - which exists so the
 *    `x-euclid-*` headers avoid a CORS preflight the gateway answers with 404 - and the proxy in front
 *    strips the prefix, so the gateway sees `/`. A signer here would have to sign what the gateway will
 *    receive rather than what the browser sent, which means the deployment's rewrite rules baked into the
 *    client. They can change; a 401 does not say that they did.
 * 3. *euclid-ndk cannot do it for us.* It is imported `import type` only - erased at compile time - and
 *    its runtime signs with `node:crypto`. Signing here means reimplementing RFC 9421 on WebCrypto,
 *    against a component list that is a wire format shared with the server.
 *
 * None of that is fatal, and a signature would end the one real problem a token has: it runs out, which
 * a multipart upload of a few thousand parts can outlive - see
 * {@link import("../modules/esm/object-upload/esm-object-upload.component.js").EsmObjectUploadDialog},
 * which asks for the password again instead.
 *
 * **Where it is kept.** `sessionStorage`, not `localStorage`: a bearer token is a credential, and one
 * scoped to the tab that obtained it outlives a reload without outliving the browser. Settings that are
 * not credentials - the namespace, the auto-reload period - live in `localStorage`, as in awsmock-ui.
 */
@Injectable({providedIn: 'root'})
export class EuclidSessionService {

    /** The current session, for anything that should re-render when the login changes. */
    readonly session$: BehaviorSubject<EuclidSession | null>;

    private readonly url: string = environment.euclidEndpoint + '/';

    constructor(private readonly http: HttpClient) {
        this.session$ = new BehaviorSubject<EuclidSession | null>(this.restore());
    }

    /** The current session, or null when nobody is logged in. */
    get session(): EuclidSession | null {
        return this.session$.value;
    }

    /** Whether there is a session whose token has not expired. */
    get loggedIn(): boolean {
        const session = this.session;
        return session !== null && isTokenValid(session.token);
    }

    /**
     * How long this session has left, in seconds. Zero when there is none, or it has already gone.
     *
     * Worth asking before something that takes a while: a token is valid for as long as it is valid
     * whatever is in flight, and an upload of a few thousand parts can outlive one. Nothing here renews
     * it - only {@link login} does, and only with a password.
     */
    get secondsLeft(): number {
        const expiry = expiryOf(this.session?.token ?? '');
        return expiry === null ? 0 : Math.max(0, Math.round(expiry - Date.now() / 1000));
    }

    /** The namespace every namespace-scoped call is restricted to. Empty means the account root. */
    get namespace(): string {
        return this.session?.namespace ?? '';
    }

    /**
     * Authenticates against EAM and keeps the session.
     *
     * `eam:login` is one of the gateway's public actions, so this is the one call that goes out with no
     * credentials on it. The server resolves the user by ID first and only falls back to the email, so
     * exactly one of the two identifies the account - sending both would silently ignore the email.
     *
     * `verificationCode` is the code emailed to a user registered on an installation that verifies email
     * addresses, and is wanted on their first login only. Logging in without one has a code sent and is
     * refused with 428, which is how another is asked for: nobody is signed in yet to ask any other way.
     * See {@link import("../modules/login/login.component.js").LoginComponent}, which is what reads the
     * four statuses this can be refused with.
     *
     * Refusals are turned into a {@link EuclidError} rather than left as Angular's own: the status is
     * what the card decides by, and the server's sentence is the only thing that says which of several
     * things went wrong. The rest of this UI gets that from the HTTP service, which this call does not
     * go through.
     */
    login(userId: string, password: string, email = '', verificationCode = ''): Observable<EuclidSession> {
        const headers = new HttpHeaders({
            'Content-Type': 'application/json',
            'x-euclid-target': 'eam',
            'x-euclid-action': 'login',
        });
        const body = {
            userId: userId,
            password: password,
            email: userId ? '' : email,
            verificationCode: verificationCode,
        };

        return this.http.post<LoginResponse>(this.url, body, {headers: headers}).pipe(
            catchError((error: HttpErrorResponse) => throwError(() => euclidError('eam', 'login', error))),
            map((response: LoginResponse) => {
                const session: EuclidSession = {
                    token: response.token ?? '',
                    userId: response.metadata?.user ?? userId,
                    accountId: response.metadata?.accountId ?? '',
                    region: response.metadata?.region ?? '',
                    accessKeyId: response.accessKeyId ?? '',
                    isAdmin: response.isAdmin ?? false,
                    namespace: localStorage.getItem('namespace') ?? '',
                };
                this.store(session);
                return session;
            }),
        );
    }

    /**
     * Logs in again as whoever this session is for.
     *
     * The one way back from an expired token: euclid has no refresh action, and this UI holds nothing it
     * could re-authenticate with by itself - the password is not kept and the secret access key is
     * dropped at login. So the password is asked for again, and everything else about the session - the
     * user, the namespace - carries over.
     */
    reLogin(password: string): Observable<EuclidSession> {
        return this.login(this.session?.userId ?? '', password);
    }

    /** Forgets the session. The token stays valid at the server until it expires. */
    logout(): void {
        sessionStorage.removeItem(SESSION_KEY);
        this.session$.next(null);
    }

    /**
     * Moves the session into another account.
     *
     * The accounts a user may work in are their own plus wherever a grant of theirs reaches - see
     * `EamService.listMyAccounts`. Which of them a request is made in travels as `x-euclid-account-id`,
     * so switching is a local change: every call after it says which account it is for, and the server
     * decides whether this user may do that there.
     *
     * The namespace goes with it. A namespace belongs to an account, so one chosen in the last account
     * means nothing in this one - and carrying it over would scope requests to a name that may not exist
     * here. Whoever switches picks a namespace next; see the login card.
     */
    setAccount(accountId: string): void {
        localStorage.setItem('accountId', accountId);
        const session = this.session;
        if (session !== null && session.accountId !== accountId) {
            this.setNamespace('');
            this.store({...this.session!, accountId: accountId});
        }
    }

    /** The account this browser was last in, which is what the login card starts on. */
    get rememberedAccount(): string {
        return localStorage.getItem('accountId') ?? '';
    }

    /**
     * Records the namespace the session has switched to.
     *
     * Only the local half: the server validates a namespace against the account and the caller's
     * grants, so the `change-namespace` round trip belongs to the EAM service, which calls this once
     * the server has agreed.
     */
    setNamespace(namespace: string): void {
        localStorage.setItem('namespace', namespace);
        const session = this.session;
        if (session !== null) {
            this.store({...session, namespace: namespace});
        }
    }

    /**
     * Who is asking, what they are scoped to, and the token that says so.
     *
     * The `x-euclid-*` headers are where euclid carries what AWS would put in the URI, so they travel on
     * every request rather than only on the ones that look like they need them.
     */
    requestHeaders(target: string, action: string): HttpHeaders {
        const session = this.session;
        let headers = new HttpHeaders({
            'Content-Type': 'application/json',
            'x-euclid-target': target,
            'x-euclid-action': action,
        });
        if (session === null) {
            return headers;
        }
        headers = headers.set('Authorization', 'Bearer ' + session.token);
        if (session.region) {
            headers = headers.set('x-euclid-region', session.region);
        }
        if (session.accountId) {
            headers = headers.set('x-euclid-account-id', session.accountId);
        }
        if (session.userId) {
            headers = headers.set('x-euclid-user-id', session.userId);
        }
        if (session.namespace) {
            headers = headers.set('x-euclid-namespace', session.namespace);
        }
        return headers;
    }

    private store(session: EuclidSession): void {
        sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
        this.session$.next(session);
    }

    /** The stored session, if there is one and its token has not already expired. */
    private restore(): EuclidSession | null {
        const stored = sessionStorage.getItem(SESSION_KEY);
        if (!stored) {
            return null;
        }
        try {
            const session = JSON.parse(stored) as EuclidSession;
            return isTokenValid(session.token) ? session : null;
        } catch {
            return null;
        }
    }
}

/**
 * Whether a JWT's `exp` is still in the future.
 *
 * The same check euclid-ndk's `isTokenValid` makes, and for the same reason: a session whose token has
 * expired is worth less than no session at all, because it sends requests that come back 401. This does
 * not verify the signature - only the server holds the secret for that, and a client that lied to
 * itself here would only be refused a moment later.
 */
export function isTokenValid(token: string): boolean {
    const expiry = expiryOf(token);
    return expiry !== null && Date.now() / 1000 < expiry;
}

/** A JWT's `exp` as the seconds it holds, or null when there is not one to read. */
function expiryOf(token: string): number | null {
    const parts = token.split('.');
    if (parts.length < 2) {
        return null;
    }
    try {
        const payload = JSON.parse(decodeBase64Url(parts[1]));
        return typeof payload?.exp === 'number' ? payload.exp : null;
    } catch {
        return null;
    }
}

/** base64url to a UTF-8 string, which is what a JWT payload is encoded as. */
function decodeBase64Url(value: string): string {
    const base64 = value.replaceAll('-', '+').replaceAll('_', '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, char => char.codePointAt(0) ?? 0);
    return new TextDecoder().decode(bytes);
}
