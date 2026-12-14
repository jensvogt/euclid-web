import {Injectable, inject} from '@angular/core';
import {BehaviorSubject, Observable, Subject} from 'rxjs';

import {environment} from '../../../environments/environment';
import {EuclidSessionService} from '../../services/euclid-session.service';

/** What one line of an application's output is, as euclid stores and sends it. */
export interface LogLine {
    /** ISO 8601, UTC: the application's own timestamp when it logged one, else when euclid read the line. */
    timestamp: string;
    /** trace, debug, info, warning, error or fatal - given one by euclid when the line said nothing. */
    level: string;
    /** `stdout` or `stderr`: which pipe it came out of. */
    stream: string;
    message: string;
}

/** One instance a watch covers, as its acknowledgement lists them. */
export interface LogTarget {
    instanceId: string;
    node: string;
    host: string;
    /** Whether the instance can actually be followed - a node that is not answering cannot. */
    available: boolean;
}

/**
 * What a watch reports, as one of four things.
 *
 * A union rather than four observables, because order matters between them: the acknowledgement names
 * the instances, the backlog arrives next and the live lines follow, and a viewer that received those
 * out of order would show a gap that never happened.
 */
export type LogEvent =
    | {kind: 'watching'; targets: LogTarget[]}
    | {kind: 'lines'; instanceId: string; node: string; host: string; backlog: boolean; entries: LogLine[]}
    | {kind: 'failed'; message: string};

/** How the one connection to the gateway stands. */
export type LogStreamState = 'idle' | 'connecting' | 'live' | 'reconnecting' | 'error';

/** The backlog a watch asks for when it says nothing, and the most the gateway will send. */
export const DEFAULT_LOG_LINES = 200;
export const MAX_LOG_LINES = 2000;

/** How long before a dropped connection is tried again: doubling from a second, capped. */
const RECONNECT_MIN_MS = 1000;
const RECONNECT_MAX_MS = 30000;

/** One watch, from the moment it is asked for to the moment its subscriber goes away. */
interface Watch {
    applicationId: string;
    instanceId: string;
    lines: number;
    /** The id of the subscribe frame in flight, and the subscription the gateway answered it with. */
    pendingId: string;
    subscription: string;
    events: Subject<LogEvent>;
}

/**
 * Live application logs, over the gateway's WebSocket.
 *
 * One connection carrying any number of watches, as euclid-rui's `LogStreamClient` does it:
 * `logs-subscribe` and `logs-unsubscribe` out, `logs-ack` and `log` frames back, each tagged with the
 * subscription it belongs to. Where an instance runs is the gateway's business - the manager's own it
 * reads in process, a worker node's it relays over that node's outbound connection - so nothing here
 * knows about nodes beyond printing which one a line came from.
 *
 * **Why a WebSocket and not an action.** There is no HTTP way to read an application's log: a tail is a
 * conversation rather than an answer, and euclid has one of those only over this socket. So this is the
 * single place in the UI that does not go through {@link EuclidHttpService}.
 *
 * **How it authenticates.** A browser cannot set a header on a WebSocket - the API takes a URL and a
 * list of subprotocols - so the bearer token goes out as the subprotocol `euclid.bearer.<token>` beside
 * the plain `euclid`, and the account, region and namespace as query parameters. The gateway copies
 * those back into the headers it already reads and authenticates the handshake exactly as it
 * authenticates every action call; see its `AdoptBrowserCredentials()`. The token is deliberately not in
 * the query string: a URL is written to access logs, proxy logs and browser history.
 *
 * The socket opens with the first watch and closes with the last, so a page nobody is following costs
 * nothing. A dropped connection is reopened with back-off and every watch subscribed again - a viewer
 * then gets its backlog a second time, which is why `watching` is reported again with it.
 */
@Injectable({providedIn: 'root'})
export class LogStreamService {

    /** How the connection stands, for a view that wants to say so. */
    readonly state$ = new BehaviorSubject<LogStreamState>('idle');

    /** Why the connection last failed, until the next one succeeds. */
    lastError = '';

    private readonly session = inject(EuclidSessionService);

    private readonly watches = new Map<string, Watch>();
    private socket: WebSocket | null = null;
    private reconnectAttempt = 0;
    private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    private nextId = 1;

    /**
     * Follows one application, or one instance of it, from the last `lines` lines.
     *
     * The watch lasts as long as the subscription to what this returns: subscribing asks the gateway,
     * unsubscribing tells it to stop, and the socket closes once the last watch has gone. Cold on
     * purpose - a viewer that is not on screen is not a watch, and the gateway should not be reading
     * files for it.
     */
    watch(applicationId: string, instanceId = '', lines: number = DEFAULT_LOG_LINES): Observable<LogEvent> {
        return new Observable<LogEvent>(subscriber => {
            const id = `w${this.nextId++}`;
            const watch: Watch = {
                applicationId: applicationId,
                instanceId: instanceId,
                lines: Math.min(Math.max(lines, 1), MAX_LOG_LINES),
                pendingId: '',
                subscription: '',
                events: new Subject<LogEvent>(),
            };
            this.watches.set(id, watch);
            const inner = watch.events.subscribe(subscriber);

            if (this.socket?.readyState === WebSocket.OPEN) {
                this.subscribe(id);
            } else {
                this.open();
            }

            return () => {
                inner.unsubscribe();
                this.stop(id);
            };
        });
    }

    // -- the connection ------------------------------------------------------------------------------

    /** The gateway's own endpoint, upgraded: http(s) becomes ws(s) and the path stays as it is. */
    private url(): string {
        const url = new URL(environment.euclidEndpoint + '/', window.location.href);
        url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';

        // Not the token: see the class note. These three say which account, region and namespace the
        // session is for, which is what the gateway reads from headers on every other call.
        const session = this.session.session;
        if (session?.accountId) {
            url.searchParams.set('accountId', session.accountId);
        }
        if (session?.region) {
            url.searchParams.set('region', session.region);
        }
        if (session?.namespace) {
            url.searchParams.set('namespace', session.namespace);
        }
        return url.toString();
    }

    private open(): void {
        if (this.watches.size === 0 || this.socket !== null) {
            return;
        }
        const token = this.session.session?.token ?? '';
        if (!token) {
            this.failAll('Not logged in.');
            return;
        }

        this.state$.next(this.reconnectAttempt === 0 ? 'connecting' : 'reconnecting');

        // The credential as a subprotocol, beside the name of the protocol itself. A JWT is base64url
        // and dots, all of which a subprotocol token may hold, so it travels as it stands.
        const socket = new WebSocket(this.url(), [`euclid.bearer.${token}`, 'euclid']);
        this.socket = socket;

        socket.onopen = () => {
            this.reconnectAttempt = 0;
            this.lastError = '';
            this.state$.next('live');
            for (const id of this.watches.keys()) {
                this.subscribe(id);
            }
        };
        socket.onmessage = (event: MessageEvent) => this.onFrame(String(event.data));
        socket.onerror = () => {
            // The browser says nothing about why a handshake failed - a refused token and an
            // unreachable gateway arrive identically - so the message says what can be said.
            this.lastError = 'The gateway closed the log connection.';
        };
        socket.onclose = () => {
            this.socket = null;
            for (const watch of this.watches.values()) {
                watch.pendingId = '';
                watch.subscription = '';
            }
            if (this.watches.size === 0) {
                this.state$.next('idle');
                return;
            }
            this.scheduleReconnect();
        };
    }

    private scheduleReconnect(): void {
        if (this.reconnectTimer !== null) {
            return;
        }
        const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_MIN_MS * 2 ** Math.min(this.reconnectAttempt, 5));
        this.reconnectAttempt += 1;
        this.state$.next('reconnecting');
        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            this.open();
        }, delay);
    }

    private closeIfIdle(): void {
        if (this.watches.size > 0) {
            return;
        }
        if (this.reconnectTimer !== null) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
        this.socket?.close();
        this.socket = null;
        this.state$.next('idle');
    }

    // -- watches -------------------------------------------------------------------------------------

    private subscribe(id: string): void {
        const watch = this.watches.get(id);
        if (!watch || this.socket?.readyState !== WebSocket.OPEN) {
            return;
        }
        watch.pendingId = `${id}-${Date.now()}`;
        const frame: Record<string, unknown> = {
            type: 'logs-subscribe',
            id: watch.pendingId,
            applicationId: watch.applicationId,
            lines: watch.lines,
        };
        if (watch.instanceId) {
            frame['instanceId'] = watch.instanceId;
        }
        this.socket.send(JSON.stringify(frame));
    }

    private stop(id: string): void {
        const watch = this.watches.get(id);
        if (!watch) {
            return;
        }
        if (watch.subscription && this.socket?.readyState === WebSocket.OPEN) {
            this.socket.send(JSON.stringify({type: 'logs-unsubscribe', subscription: watch.subscription}));
        }
        watch.events.complete();
        this.watches.delete(id);
        this.closeIfIdle();
    }

    private onFrame(text: string): void {
        let frame: Record<string, unknown>;
        try {
            frame = JSON.parse(text) as Record<string, unknown>;
        } catch {
            return;
        }

        switch (frame['type']) {
            case 'logs-ack': {
                const id = this.watchForPending(String(frame['id'] ?? ''));
                const watch = id ? this.watches.get(id) : undefined;
                const subscription = String(frame['subscription'] ?? '');
                if (!watch) {
                    // The watch was dropped while its subscribe was in flight: let the subscription go
                    // rather than leaving the gateway reading a file for nobody.
                    if (subscription && this.socket?.readyState === WebSocket.OPEN) {
                        this.socket.send(JSON.stringify({type: 'logs-unsubscribe', subscription: subscription}));
                    }
                    return;
                }
                watch.subscription = subscription;
                watch.pendingId = '';
                watch.events.next({kind: 'watching', targets: (frame['targets'] as LogTarget[]) ?? []});
                return;
            }
            case 'log': {
                const id = this.watchForSubscription(String(frame['subscription'] ?? ''));
                const watch = id ? this.watches.get(id) : undefined;
                if (!watch) {
                    return;
                }
                watch.events.next({
                    kind: 'lines',
                    instanceId: String(frame['instanceId'] ?? ''),
                    node: String(frame['node'] ?? ''),
                    host: String(frame['host'] ?? ''),
                    backlog: frame['backlog'] === true,
                    entries: (frame['entries'] as LogLine[]) ?? [],
                });
                return;
            }
            case 'error': {
                // An error naming a subscribe in flight is that watch refused. Any other error belongs
                // to some other frame on this connection and is not this viewer's to report.
                const id = this.watchForPending(String(frame['id'] ?? ''));
                const watch = id ? this.watches.get(id) : undefined;
                if (!watch || !id) {
                    return;
                }
                watch.events.next({kind: 'failed', message: String(frame['message'] ?? 'refused by the gateway')});
                watch.events.complete();
                this.watches.delete(id);
                this.closeIfIdle();
                return;
            }
            case 'lag': {
                // The gateway dropped frames this connection was too slow to take, so every watch on it
                // may have a gap. Said in the log itself, where the gap is.
                const dropped = Number(frame['dropped'] ?? 0);
                for (const watch of this.watches.values()) {
                    watch.events.next({
                        kind: 'lines',
                        instanceId: '',
                        node: '',
                        host: '',
                        backlog: false,
                        entries: [{
                            timestamp: new Date().toISOString(),
                            level: 'warning',
                            stream: 'stderr',
                            message: `[${dropped} frame(s) dropped - the view was too slow to keep up]`,
                        }],
                    });
                }
                return;
            }
            default:
                return;
        }
    }

    /** Tells every watch why it stopped, and forgets them: for a failure none of them can recover from. */
    private failAll(message: string): void {
        this.lastError = message;
        this.state$.next('error');
        for (const [id, watch] of [...this.watches.entries()]) {
            watch.events.next({kind: 'failed', message: message});
            watch.events.complete();
            this.watches.delete(id);
        }
    }

    private watchForPending(pendingId: string): string {
        if (!pendingId) {
            return '';
        }
        for (const [id, watch] of this.watches) {
            if (watch.pendingId === pendingId) {
                return id;
            }
        }
        return '';
    }

    private watchForSubscription(subscription: string): string {
        if (!subscription) {
            return '';
        }
        for (const [id, watch] of this.watches) {
            if (watch.subscription === subscription) {
                return id;
            }
        }
        return '';
    }
}
