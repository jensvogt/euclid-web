import {Injectable} from '@angular/core';
import {map, Observable} from 'rxjs';
import type {AllowedSources, Listener, Route} from 'euclid-ndk';

import {EuclidHttpService, namespaceOf, Page} from '../../../services/euclid-http.service';
import {textFrom} from '../../../shared/text-utils';

export const TARGET = 'eag';

/** How a route authenticates the requests it carries. */
export const ROUTE_AUTH_NONE = 'NONE';
export const ROUTE_AUTH_EUCLID = 'EUCLID';
export const ROUTE_AUTH_BASIC = 'BASIC';
export const ROUTE_AUTHENTICATION = [ROUTE_AUTH_NONE, ROUTE_AUTH_EUCLID, ROUTE_AUTH_BASIC];

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

/**
 * What a route's allow-list is called when it has no entries.
 *
 * Said rather than left blank, because an empty {@link Route.allowedSources} means **every** address
 * and not none - a blank in a column of them reads as exactly the opposite. euclid-rui says `ANY` in
 * the same place for the same reason.
 */
export const SOURCES_ANY = 'ANY';

/** EAG - euclid's API gateway: the paths it publishes and the ports it serves them on. */
@Injectable({providedIn: 'root'})
export class EagService {

    constructor(private readonly http: EuclidHttpService) {
    }

    // -- routes --------------------------------------------------------------------------------

    /**
     * The routes whose path starts with a prefix, as a page.
     *
     * EAG answers with every match at once, so the paging is local - see
     * {@link import('../../eap/service/eap.service').EapService.listApplications}, which is in the same
     * position. The listing is the session's own account and namespace: it shows what the session can then
     * address, rather than everything the gateway serves.
     */
    listRoutes(prefix = '', pageSize = 10, pageIndex = 0, sortColumn = 'path', sortDirection: 'asc' | 'desc' = 'asc', matchType = ''): Observable<Page<Route>> {
        return this.http.all<Route>(TARGET, 'list-routes', 'routes', {prefix: prefix, matchType: matchType}).pipe(
            map((items: Route[]) => {
                const sorted = [...items].sort((left, right) => {
                    const a = (left as unknown as Record<string, unknown>)[sortColumn];
                    const b = (right as unknown as Record<string, unknown>)[sortColumn];
                    return textFrom(a).localeCompare(textFrom(b));
                });
                if (sortDirection === 'desc') {
                    sorted.reverse();
                }
                return {
                    total: items.length,
                    items: sorted.slice(pageIndex * pageSize, (pageIndex + 1) * pageSize),
                };
            }),
        );
    }

    getRoute(routeId: string): Observable<Route> {
        return this.http.call<Route>(TARGET, 'get-route', {routeId: routeId});
    }

    /**
     * Publishes a path that reaches an application.
     *
     * A route names either an application or a module action, never both and never neither - the server
     * refuses the other two combinations, so the dialogs offer one or the other rather than a form that can
     * be filled in wrongly.
     */
    createRoute(routeId: string, path: string, applicationId: string, methods: string[],
                authentication = ROUTE_AUTH_NONE, allowedSources: string[] = []): Observable<unknown> {
        return this.http.call(TARGET, 'create-route', {
            routeId: routeId,
            path: path,
            applicationId: applicationId,
            methods: methods,
            authentication: authentication,
            allowedSources: allowedSources,
            active: true,
        });
    }

    /** Publishes a path that reaches one action of a euclid module rather than an application. */
    createModuleRoute(routeId: string, path: string, moduleTarget: string, moduleAction: string, methods: string[],
                      authentication = ROUTE_AUTH_NONE, allowedSources: string[] = []): Observable<unknown> {
        return this.http.call(TARGET, 'create-route', {
            routeId: routeId,
            path: path,
            moduleTarget: moduleTarget,
            moduleAction: moduleAction,
            methods: methods,
            authentication: authentication,
            allowedSources: allowedSources,
            active: true,
        });
    }

    /**
     * Takes a route out of service, or puts it back.
     *
     * How something stops being exposed in a hurry: the route stays exactly as it was and comes back the same,
     * which deleting and recreating it would not guarantee.
     */
    setRouteActive(routeId: string, active: boolean): Observable<unknown> {
        return this.http.call(TARGET, 'update-route', {routeId: routeId, active: active});
    }

    /**
     * Replaces a route's allow-list with these entries.
     *
     * Through `update-route` rather than the `add-` and `remove-allowed-source` pair, because what the
     * dialog shows is the whole list and what somebody edits there is the whole list: sending the
     * difference would mean working out two sets from one text field and making two calls that can half
     * succeed. The server checks and canonicalises every entry, and refuses the lot if one of them is
     * not an address or a network - so a typo never silently drops the entry its author cared about.
     *
     * An empty list opens the route to every address again. That is what the server means by it, and it
     * is why the dialog asks before sending one.
     */
    setAllowedSources(routeId: string, allowedSources: string[]): Observable<unknown> {
        return this.http.call(TARGET, 'update-route', {routeId: routeId, allowedSources: allowedSources});
    }

    /**
     * One route's allow-list on its own, with `restricted` beside it.
     *
     * `restricted` rather than the length of the list is the thing to read, which is why this action
     * exists at all when the route already carries the list: an empty list means every address, and a
     * caller that read it as "nothing may reach this" would have it exactly backwards.
     */
    listAllowedSources(routeId: string): Observable<AllowedSources> {
        return this.http.call<AllowedSources>(TARGET, 'list-allowed-sources', {routeId: routeId});
    }

    /** Deletes a route, which stops the gateway serving its path. */
    deleteRoute(routeId: string): Observable<unknown> {
        return this.http.call(TARGET, 'delete-route', {routeId: routeId});
    }

    // -- listeners -----------------------------------------------------------------------------

    /** The ports the gateway is listening on, and the certificate each is serving. */
    listListeners(): Observable<Page<Listener>> {
        return this.http.page<Record<string, unknown>>(TARGET, 'list-listeners', 'listeners').pipe(
            map((page: Page<Record<string, unknown>>) => ({
                total: page.total,
                items: page.items.map(listenerOf),
            })),
        );
    }
}

/**
 * One listener, with its certificate gathered into an object.
 *
 * The server sends a listener flat: the certificate's name is `certificate`, and everything about that
 * certificate is a `certificate*` field beside it. euclid-ndk's parser folds those into a nested
 * {@link ListenerCertificate} and renames the name to `certificateName`; this UI reads the raw answer
 * and never runs that parser, so it does the same folding here.
 *
 * `certificateFound` is what says whether there is a certificate to describe at all - a plain HTTP
 * listener has none, and so does an HTTPS one whose certificate the server could not find, which is a
 * different thing from a port that never came up.
 */
function listenerOf(wire: Record<string, unknown>): Listener {
    const found = Boolean(wire['certificateFound']);

    return {
        namespace: namespaceOf(wire),
        port: Number(wire['port'] ?? 0),
        protocol: textFrom(wire['protocol']),
        serving: Boolean(wire['serving']),
        certificateName: textFrom(wire['certificate']),
        certificateConfigured: textFrom(wire['certificateConfigured']),
        certificate: found
            ? {
                ern: textFrom(wire['certificateErn']),
                subject: textFrom(wire['certificateSubject']),
                issuer: textFrom(wire['certificateIssuer']),
                serialNumber: textFrom(wire['certificateSerialNumber']),
                fingerprint: textFrom(wire['certificateFingerprint']),
                subjectAltNames: (wire['certificateSubjectAltNames'] as string[]) ?? [],
                generated: Boolean(wire['certificateGenerated']),
                notBefore: textFrom(wire['certificateNotBefore']),
                notAfter: textFrom(wire['certificateNotAfter']),
                expired: Boolean(wire['certificateExpired']),
            }
            : null,
    };
}
