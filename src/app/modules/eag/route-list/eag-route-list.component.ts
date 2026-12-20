import {Component, ChangeDetectionStrategy} from '@angular/core';
import type {Route} from 'euclid-ndk';

import {dateConversion} from '../../../shared/date-utils.component';
import {EuclidListComponent} from '../../../shared/list/euclid-list.component';
import {EUCLID_LIST_IMPORTS} from '../../../shared/list/list-imports';
import {ListFeature} from '../../../shared/list/list-feature';
import {EagService, HTTP_METHODS, ROUTE_AUTHENTICATION, ROUTE_AUTH_NONE, SOURCES_ANY} from '../service/eag.service';
import {eagRouteListFeature} from './state/eag-route-list.state';
import {textOf} from '../../../shared/resource-add/resource-add.component';

/** The paths the gateway publishes, and what each of them reaches. */
@Component({
    selector: 'eag-route-list',
    templateUrl: './eag-route-list.component.html',
    styleUrls: ['../../../shared/list/list.component.scss'],
    standalone: true,
    changeDetection: ChangeDetectionStrategy.Eager,
    imports: [EUCLID_LIST_IMPORTS],
})
export class EagRouteListComponent extends EuclidListComponent<Route> {

    override readonly feature: ListFeature<Route> = eagRouteListFeature;
    override readonly columns = [
        'path', 'target', 'methods', 'authentication', 'sources', 'active', 'modified', 'actions',
    ];

    protected readonly dateConversion = dateConversion;
    protected readonly anySource = SOURCES_ANY;

    constructor(private readonly eagService: EagService) {
        super();
    }

    /**
     * Publishes a path that reaches an application.
     *
     * A separate dialog from {@link createModuleRoute} rather than one form with both fields, because the
     * server refuses a route that names both an application and a module action, and refuses one that names
     * neither. Two dialogs cannot be filled in wrongly.
     */
    createRoute(): void {
        this.addThen(
            'Publish a route to an application',
            [
                {name: 'routeId', label: 'Route ID', required: true},
                {name: 'path', label: 'Path', required: true, hint: 'Matched on whole segments, so /api/v1.0 does not match /api/v1X0.'},
                {name: 'applicationId', label: 'Application ID', required: true},
                {name: 'methods', label: 'Methods', hint: 'Comma separated, e.g. ' + HTTP_METHODS.join(',') + '. Empty allows all.'},
                {name: 'authentication', label: 'Authentication', type: 'select', options: ROUTE_AUTHENTICATION, value: ROUTE_AUTH_NONE},
                {name: 'allowedSources', label: 'Allowed sources', hint: SOURCES_HINT},
            ],
            values => this.eagService.createRoute(
                textOf(values['routeId']),
                textOf(values['path']),
                textOf(values['applicationId']),
                methodsOf(textOf(values['methods'])),
                textOf(values['authentication']),
                sourcesOf(textOf(values['allowedSources'])),
            ),
            'Route published',
        );
    }

    /** Publishes a path that reaches one action of a euclid module. The pair is required, not optional. */
    createModuleRoute(): void {
        this.addThen(
            'Publish a route to a module action',
            [
                {name: 'routeId', label: 'Route ID', required: true},
                {name: 'path', label: 'Path', required: true},
                {name: 'moduleTarget', label: 'Module', required: true, hint: 'eqs, esm, ens...'},
                {name: 'moduleAction', label: 'Action', required: true, hint: 'A target with no action answers 400 for every request.'},
                {name: 'methods', label: 'Methods', hint: 'Comma separated. Empty allows all.'},
                {name: 'authentication', label: 'Authentication', type: 'select', options: ROUTE_AUTHENTICATION, value: ROUTE_AUTH_NONE},
                {name: 'allowedSources', label: 'Allowed sources', hint: SOURCES_HINT},
            ],
            values => this.eagService.createModuleRoute(
                textOf(values['routeId']),
                textOf(values['path']),
                textOf(values['moduleTarget']),
                textOf(values['moduleAction']),
                methodsOf(textOf(values['methods'])),
                textOf(values['authentication']),
                sourcesOf(textOf(values['allowedSources'])),
            ),
            'Module route published',
        );
    }

    /**
     * Takes a route out of service, or puts it back.
     *
     * How something stops being exposed in a hurry: the route stays as it was and comes back the same, which
     * deleting and recreating it would not guarantee.
     */
    toggleActive(route: Route): void {
        this.run(
            this.eagService.setRouteActive(route.routeId, !route.active),
            route.active ? 'Route deactivated' : 'Route activated',
        );
    }

    deleteRoute(route: Route): void {
        this.confirmThen(
            {
                title: 'Delete route',
                message: `Delete ${route.routeId}? The gateway stops serving ${route.path}. To take it out of service temporarily, deactivate it instead.`,
            },
            this.eagService.deleteRoute(route.routeId),
            'Route deleted',
        );
    }

    /**
     * Who may call this route, as the whole list, in one field.
     *
     * The whole list rather than an add and a remove, because that is what somebody editing an
     * allow-list is doing: looking at what is in it and deciding what should be. The server takes the
     * replacement, checks every entry and refuses the lot if one of them is not an address or a network
     * - so a typo cannot silently drop the entry its author cared about.
     *
     * Emptying the field opens the route to every address. That is said in the note rather than behind
     * a second confirmation, because it is the state the field is being moved away from or back to and
     * it should be readable while the decision is being made, not afterwards.
     */
    setAllowedSources(route: Route): void {
        const listed = route.allowedSources ?? [];
        this.addThen(
            'Allowed sources of ' + route.routeId,
            [
                {
                    name: 'restricted',
                    label: listed.length > 0
                        ? `${route.path} answers only these ${listed.length} address(es) or network(s). Emptying the`
                            + ' field below opens it to every address again.'
                        : `${route.path} answers every address. Filling the field below in closes it to`
                            + ' everything else: a caller outside the list is answered 403 before anything'
                            + ' is forwarded.',
                    type: 'note',
                },
                {
                    name: 'allowedSources',
                    label: 'Allowed sources',
                    value: listed.join(', '),
                    hint: SOURCES_HINT,
                },
            ],
            values => this.eagService.setAllowedSources(route.routeId, sourcesOf(textOf(values['allowedSources']))),
            'Allowed sources changed',
            'Save',
        );
    }

    /**
     * The allow-list in a cell: what it holds, or that it holds nothing.
     *
     * `ANY` rather than an empty cell, as euclid-rui says it too. An empty list means every address, and
     * a blank in a column called Sources reads as the opposite - as a route nobody can reach.
     */
    sources(route: Route): string {
        const listed = route.allowedSources ?? [];
        if (listed.length === 0) {
            return SOURCES_ANY;
        }
        return listed.length === 1 ? listed[0] : `${listed[0]} +${listed.length - 1}`;
    }

    /** The whole list, for the tooltip over the cell that can only show the first of them. */
    sourcesTooltip(route: Route): string {
        const listed = route.allowedSources ?? [];
        return listed.length === 0
            ? 'Every address may call this route.'
            : listed.join(', ');
    }

    /** What a route reaches: an application, or one action of a module. Never both. */
    target(route: Route): string {
        if (route.applicationId) {
            return route.applicationId;
        }
        return route.moduleTarget ? route.moduleTarget + ':' + route.moduleAction : '-';
    }
}

/**
 * What the allowed-sources field says it accepts, which is also what the server accepts.
 *
 * Shared by the two create dialogs and the editor, so the three cannot drift into describing the same
 * field differently.
 */
const SOURCES_HINT = 'Addresses or CIDR networks, separated by commas or spaces:'
    + ' 10.0.0.0/8, 192.168.1.7, 2001:db8::/32. Empty means every address may call the route.'
    + ' A network with bits set past its prefix - 10.1.2.3/8 - is refused rather than widened,'
    + ' since an allow-list is not the place to guess which of the two was meant.';

/** A comma-separated list of methods, with the blanks dropped. Empty means the route allows all of them. */
function methodsOf(input: string): string[] {
    return input.split(',').map(method => method.trim().toUpperCase()).filter(method => method.length > 0);
}

/**
 * The allow-list as typed, split up.
 *
 * Commas, spaces, semicolons and new lines all separate, because a list of networks is as often pasted
 * out of a ticket or a firewall rule as typed. Nothing here checks an entry: the server parses every one
 * of them and refuses the whole list if one does not read as an address or a network, and a second
 * opinion in the browser could only disagree with it.
 */
function sourcesOf(input: string): string[] {
    return input.split(/[\s,;]+/).map(source => source.trim()).filter(source => source.length > 0);
}
