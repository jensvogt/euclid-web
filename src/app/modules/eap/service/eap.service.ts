import {Injectable} from '@angular/core';
import {map, Observable, throwError} from 'rxjs';
import type {
    Application,
    EgressLimits,
    EgressSites,
    RebalanceResult,
    RestartResult,
    WorkerNode,
    WorkerNodeDetails,
} from 'euclid-ndk';

import {EuclidHttpService, namespaceOf, Page} from '../../../services/euclid-http.service';
import {textFrom} from '../../../shared/text-utils';

export const TARGET = 'eap';

/**
 * A machine's memory as a column reads it: `48 GiB / 128 GiB`, or the total alone when nothing said
 * how much is in use.
 *
 * Whole GiB from ten up, where a decimal changes on every renewal and says nothing; one decimal below
 * that, and MiB under a gibibyte. The same rounding euclid-rui uses, so the two agree about a machine.
 *
 * Zero is "the node has not said" rather than "no memory" - a platform with no reading, or a worker
 * too old to report one - which is why that reads as a dash and not as an empty machine.
 */
export function machineMemory(node: WorkerNode): string {
    const total = node.memoryTotalMb ?? 0;
    if (total <= 0) {
        return '-';
    }
    const used = node.memoryUsedMb ?? 0;
    return used > 0 ? `${gibText(used)} / ${gibText(total)}` : gibText(total);
}

/** The share in use, as a whole percentage, or -1 when the node did not say. */
export function machineMemoryPercent(node: WorkerNode): number {
    const total = node.memoryTotalMb ?? 0;
    const used = node.memoryUsedMb ?? 0;
    return total > 0 && used > 0 ? Math.round(100 * used / total) : -1;
}

/**
 * The node's one-minute load average, and what it comes to per CPU.
 *
 * Per core is the figure placement compares nodes on, and the one worth reading: one per core is the
 * saturation point whatever the hardware, where the raw number means nothing without knowing how big
 * the machine is. A node that reported no CPU count shows the raw figure alone.
 */
export function loadText(node: WorkerNode): string {
    const load = node.loadAverage ?? 0;
    const cores = node.cpuCount ?? 0;
    return cores > 0 ? `${load.toFixed(2)} (${(load / cores).toFixed(2)}/core)` : load.toFixed(2);
}

/**
 * Whether this node is at or past one per core, which is where it has no idle CPU left.
 *
 * Zero is not idle and not busy: a heartbeat that carried no reading looks exactly like an idle
 * machine, and a node sharing the manager's own host publishes none at all - so it is never flagged.
 */
export function saturated(node: WorkerNode): boolean {
    const cores = node.cpuCount ?? 0;
    return cores > 0 && (node.loadAverage ?? 0) / cores >= 1;
}

function gibText(mb: number): string {
    const gib = mb / 1024;
    if (gib < 1) {
        return `${Math.round(mb)} MiB`;
    }
    return `${gib >= 10 ? Math.round(gib) : Math.round(gib * 10) / 10} GiB`;
}

export const RUNTIME_JAVA = 'JAVA';
export const RUNTIME_JAVA21 = 'JAVA21';
export const RUNTIME_JAVA25 = 'JAVA25';
export const RUNTIME_PYTHON = 'PYTHON';
export const RUNTIME_NODEJS = 'NODEJS';
export const RUNTIME_BINARY = 'BINARY';
export const RUNTIME_RUST = 'RUST';

/**
 * Every runtime the server will store, in the order it declares them.
 *
 * Java is the only one that comes in versions, and deliberately: a host runs several JDKs and a jar
 * built for 25 does not start under 21 at all, so the version is asked for by name rather than left to
 * whichever `java` the manager finds first. Plain `JAVA` still means exactly that - whichever one the
 * host calls `java` - and is what everything deployed before the versioned ones runs under.
 */
export const RUNTIMES = [
    RUNTIME_JAVA, RUNTIME_JAVA21, RUNTIME_JAVA25, RUNTIME_PYTHON, RUNTIME_NODEJS, RUNTIME_BINARY, RUNTIME_RUST,
];

export const LOG_LEVELS = ['trace', 'debug', 'info', 'warning', 'error', 'fatal', 'off'];

export const STATE_RUNNING = 'RUNNING';
export const STATE_STOPPED = 'STOPPED';

/**
 * What finishing means for an application, and so whether an exit is a fault.
 *
 * A JOB runs to completion and nothing restarts it; a PROCESS is held at its instance count. An
 * application stored before the field existed reads as PROCESS, and a type this UI does not know reads
 * as itself rather than being mapped onto one of the two - so "not a job" is the test, never "is a
 * process". See euclid-ndk's `Application.type`.
 */
export const TYPE_PROCESS = 'PROCESS';
export const TYPE_JOB = 'JOB';

/** The two halves the application list shows apart - see {@link ListQueryProps.kind}. */
export const KIND_SERVICES = 'services';
export const KIND_JOBS = 'jobs';

/** Whether this application is a job: something that runs and finishes, rather than something kept up. */
export function isJob(application: Application): boolean {
    return application.type === TYPE_JOB;
}

/**
 * Whether an application belongs in the half of the list being shown.
 *
 * An empty kind is every application, which is what a caller asking for the listing itself gets.
 */
export function ofKind(application: Application, kind: string): boolean {
    if (kind === KIND_JOBS) {
        return isJob(application);
    }
    if (kind === KIND_SERVICES) {
        return !isJob(application);
    }
    return true;
}

/**
 * The site standing for every site of an application that has no limit of its own.
 *
 * Only {@link EapService.setEgressLimit} and {@link EapService.deleteEgressLimit} take it; nothing acquires
 * a permit for it, which is why its row reports no tokens, nothing in flight and no last use.
 */
export const EGRESS_ALL_SITES = '*';

/**
 * Everything `create-application` takes beyond the four it requires.
 *
 * Every field is optional and every one of them is a decision somebody can decline to make: a version
 * read out of the artifact name, the default runtime command, one instance, no limits, a technical
 * principal of euclid's own making, and a long-running process rather than a job.
 */
export interface CreateApplicationOptions {
    version?: string;
    command?: string;
    minInstances?: number;
    maxInstances?: number;
    /** `PROCESS` or `JOB`. Left out, the server stores a `PROCESS`. */
    type?: string;
    /** A cron expression, in UTC. Only on a `JOB`; the server refuses it on anything else. */
    schedule?: string;
    /** An existing principal to run as. Empty is a dedicated one euclid makes and deletes with it. */
    user?: string;
    memoryLimitMb?: number;
    cpuLimit?: number;
}

export const DEFAULT_MIN_INSTANCES = 1;
export const DEFAULT_MAX_INSTANCES = 1;
export const DEFAULT_READY_TIMEOUT_MS = 30000;

/**
 * The smallest limits the server will store, and the figure that removes a limit.
 *
 * Both floors are the server's own - `kMinimumMemoryLimitMb` and `kMinimumCpuLimit` - and are here so a
 * dialog can say them before a round trip rather than after a refusal. They are low bars with a reason:
 * under 64 MiB nothing euclid runs gets as far as loading a class, and the kernel cannot throttle a
 * process to less than one millisecond in a hundred. A limit below either is a typo, not a setting.
 */
export const NO_LIMIT = 0;
export const MIN_MEMORY_LIMIT_MB = 64;
export const MIN_CPU_LIMIT = 0.01;

/** EAP - euclid's application platform: deployed applications and the instances answering for them. */
/**
 * What to address a node by: its whole identity, or its name from a server that has no identities.
 *
 * A *name* is claimed within one region, account and namespace, so it is one node's only until a second
 * namespace registers a worker under it - and `get-node`, `drain-node` and `delete-node` refuse an
 * ambiguous name with a 409 that lists the ids to choose from rather than picking one (`operatorNode` in
 * EapServer.cpp). The id is what makes that refusal impossible, and every one of those actions takes
 * either, so there is nothing to lose by always sending it.
 *
 * Empty `id` is a server from before nodes had one, where the name is all there is and is also all that
 * server can be asked with.
 */
export function nodeAddress(node: WorkerNode): string {
    return node.id || node.name;
}

/**
 * Which namespace a node serves, as a row or a details page says it.
 *
 * Three answers rather than two. A name is the namespace it serves; empty is *every* namespace of its
 * account, which is a node registered without one and is the usual case; and a node whose answer carries
 * no region at all came from a server that does not send any of this, where "all" would be a claim
 * rather than a fact. euclid-rui's node page reads it the same way, by the same test.
 */
export function namespaceText(node: WorkerNode): string {
    // Not `node.namespace`, although euclid-ndk 0.30 declares it a plain string: that type describes what
    // the SDK's parser produces, and this UI reads the server's answer as it arrives, so a server older
    // than the field leaves undefined behind whatever the type says. An absent region is that server, and
    // "all" would be a claim rather than a fact.
    if (!node.region) {
        return '-';
    }
    return namespaceOf(node) || 'all';
}

@Injectable({providedIn: 'root'})
export class EapService {

    constructor(private readonly http: EuclidHttpService) {
    }

    /**
     * The applications whose ID starts with a prefix, as a page.
     *
     * EAP answers with every match at once - an installation has tens of applications rather than thousands -
     * so the page a list view needs is cut here. Sorting and paging are therefore local to the browser for
     * this module, unlike the eight that page at the server.
     *
     * `kind` narrows it to services or to jobs before any of that happens, which is what makes the two
     * tabs two listings: the total belongs to the tab being shown, so its paginator counts jobs rather
     * than everything and page three of the services is not page three of the applications.
     */
    listApplications(
        prefix = '',
        pageSize = 10,
        pageIndex = 0,
        sortColumn = 'applicationId',
        sortDirection: 'asc' | 'desc' = 'asc',
        matchType = '',
        kind = '',
    ): Observable<Page<Application>> {
        return this.http.all<Application>(TARGET, 'list-applications', 'applications', {prefix: prefix, matchType: matchType}).pipe(
            map((items: Application[]) => {
                const matching = items.filter(application => ofKind(application, kind));
                const sorted = [...matching].sort((left, right) => compare(left, right, sortColumn));
                if (sortDirection === 'desc') {
                    sorted.reverse();
                }
                return {
                    total: matching.length,
                    items: sorted.slice(pageIndex * pageSize, (pageIndex + 1) * pageSize),
                };
            }),
        );
    }

    // -- worker nodes --------------------------------------------------------------------------

    /**
     * The worker nodes registered to this account, live or not.
     *
     * A node registers itself and renews a lease, so this is the fleet as it has reported itself rather
     * than anything configured here - and a node that stopped renewing stays in the listing with
     * `live: false`, which is what tells an absent host from a deregistered one.
     *
     * Paged and filtered here, as {@link listApplications} is: `list-nodes` answers with every node at
     * once, since an installation has tens of hosts rather than thousands. It takes no prefix either, so
     * the prefix box narrows by name on this side.
     *
     * The listing is not narrowed by the session's namespace, unlike an application listing: a host
     * belongs to the account, and a node may serve one namespace of it or all of them - which is what
     * the row says rather than what this filters on.
     */
    listNodes(prefix = '', pageSize = 10, pageIndex = 0, sortColumn = 'name', sortDirection: 'asc' | 'desc' = 'asc'): Observable<Page<WorkerNode>> {
        return this.http.all<WorkerNode>(TARGET, 'list-nodes', 'nodes').pipe(
            map((nodes: WorkerNode[]) => {
                const matching = prefix ? nodes.filter(node => node.name.startsWith(prefix)) : nodes;
                const sorted = [...matching].sort((left, right) => compare(left, right, sortColumn));
                if (sortDirection === 'desc') {
                    sorted.reverse();
                }
                return {
                    total: matching.length,
                    items: sorted.slice(pageIndex * pageSize, (pageIndex + 1) * pageSize),
                };
            }),
        );
    }

    /**
     * One node, and what it is holding slots for. A listing leaves the applications off; this does not.
     *
     * `node` is a name or the whole identity - see {@link nodeAddress}, which is what the pages send. A
     * name several nodes answer to is refused with a 409 rather than resolved to one of them.
     */
    getNode(node: string): Observable<WorkerNodeDetails> {
        return this.http.call<WorkerNodeDetails>(TARGET, 'get-node', {node: node});
    }

    /**
     * Stops new instances being placed on a node, and lets the ones it has leave as they are replaced.
     *
     * Not a stop: the node keeps running what it has and keeps renewing its lease, so the pool drifts off
     * it rather than going down with it. `drained: false` puts it back into service.
     *
     * A name or an identity, as {@link getNode} takes - and draining the wrong host is what an ambiguous
     * name would cost here, so the pages send {@link nodeAddress}.
     */
    drainNode(node: string, drained = true): Observable<unknown> {
        return this.http.call(TARGET, 'drain-node', {node: node, drained: drained});
    }

    /**
     * Removes a node's registration, which is how its name is freed for another host.
     *
     * Administrator only, and it stops nothing: a worker still running registers itself again on its next
     * renewal. Taking a host out of service is draining it, then stopping the worker, then this.
     *
     * A name or an identity, as {@link getNode} takes. Freeing a name that several nodes answer to is
     * where naming the wrong one would cost most, which is why the server refuses the ambiguous name here
     * too and why the pages send {@link nodeAddress}.
     */
    deleteNode(node: string): Observable<unknown> {
        return this.http.call(TARGET, 'delete-node', {node: node});
    }

    // -- applications --------------------------------------------------------------------------

    getApplication(applicationId: string): Observable<Application> {
        return this.http.call<Application>(TARGET, 'get-application', {applicationId: applicationId});
    }

    /**
     * Creates an application from an artifact already in a bucket.
     *
     * `bucket` is a bucket name rather than an ERN, and `artifact` the object key within it - which is what
     * the server takes, so it is what the dialog asks for.
     */
    createApplication(
        applicationId: string,
        runtime: string,
        bucket: string,
        artifact: string,
        options: CreateApplicationOptions = {},
    ): Observable<unknown> {
        const payload: Record<string, unknown> = {
            applicationId: applicationId,
            runtime: runtime,
            bucket: bucket,
            artifact: artifact,
            version: options.version ?? '',
            command: options.command ?? '',
            arguments: [],
            environment: {},
            buckets: [],
            queues: [],
            // Empty is what gets the application a technical principal of its own - see the field's
            // note above. A name here is a principal that has to exist and to have an access key.
            user: options.user ?? '',
            minInstances: options.minInstances ?? DEFAULT_MIN_INSTANCES,
            maxInstances: options.maxInstances ?? DEFAULT_MAX_INSTANCES,
            readyTimeoutMs: DEFAULT_READY_TIMEOUT_MS,
            memoryLimitMb: options.memoryLimitMb ?? NO_LIMIT,
            cpuLimit: options.cpuLimit ?? NO_LIMIT,
        };
        // Left out rather than sent empty: the server reads a `type` it does not recognise as a
        // refusal rather than as PROCESS, and it refuses a schedule on anything but a JOB - so a
        // schedule that was typed and then abandoned when the type changed must not travel.
        if (options.type) {
            payload['type'] = options.type;
        }
        if (options.schedule) {
            payload['schedule'] = options.schedule;
        }
        return this.http.call(TARGET, 'create-application', payload);
    }

    /**
     * Asks for an application to start.
     *
     * Asking is all it does: the desired state changes and the manager acts on it, so the application that
     * comes back is usually still `STOPPED`. The list will show it running on the next reload.
     */
    startApplication(applicationId: string): Observable<unknown> {
        return this.http.call(TARGET, 'start-application', {applicationId: applicationId});
    }

    stopApplication(applicationId: string): Observable<unknown> {
        return this.http.call(TARGET, 'stop-application', {applicationId: applicationId});
    }

    /**
     * Points an application at a new build of itself. The artifact defaults to the one already deployed.
     *
     * The server refuses a redeploy whose artifact hashes the same as the one running, because a
     * deployment that changes no bytes is a restart dressed up as one. `force` is for the cases where
     * that is the point: putting a deleted artifact back, or restarting a pool onto the same build after
     * a host lost its copy.
     */
    redeployApplication(applicationId: string, artifact = '', version = '', force = false): Observable<unknown> {
        const payload: Record<string, unknown> = {applicationId: applicationId};
        if (artifact) {
            payload['artifact'] = artifact;
        }
        if (version) {
            payload['version'] = version;
        }
        if (force) {
            payload['force'] = true;
        }
        return this.http.call(TARGET, 'redeploy-application', payload);
    }

    /**
     * Cycles the instances.
     *
     * Asking, like starting and stopping: the request is recorded and the manager stops and starts the
     * pool on its next reconcile, so what comes back says how many instances were running when it was
     * asked rather than how many came back.
     */
    restartApplication(applicationId: string): Observable<RestartResult> {
        return this.http.call<RestartResult>(TARGET, 'restart-application', {applicationId: applicationId});
    }

    /**
     * Changes the range the pool is kept within, without restarting what is running.
     *
     * Its own action rather than two fields on {@link updateApplication}, and the difference is the
     * whole point: an update writes the definition and stamps its modification date, and the manager
     * restarts a pool whose application changed since it started it. Scaling that way stops every
     * instance and starts it again - at the moment somebody asked for more capacity, which is the worst
     * moment for it.
     *
     * A bound left out is left as it stands, so a ceiling can be raised without touching the floor. The
     * pair is checked as it *will* stand, so raising only the floor past the stored ceiling is refused;
     * a floor of zero is refused too, since an application desired RUNNING with no instances reads
     * everywhere as a pool that failed to start, and stopping it is how one is taken out of service.
     *
     * Nothing is started or stopped by this call: what is set is the room the autoscaler works in, and
     * it moves toward it on the next reconcile.
     */
    scaleApplication(applicationId: string, bounds: {minInstances?: number; maxInstances?: number}): Observable<Application> {
        const payload: Record<string, unknown> = {applicationId: applicationId};
        if (bounds.minInstances !== undefined) {
            payload['minInstances'] = bounds.minInstances;
        }
        if (bounds.maxInstances !== undefined) {
            payload['maxInstances'] = bounds.maxInstances;
        }
        return this.http.call<Application>(TARGET, 'scale-application', payload);
    }

    /**
     * Sets what one instance may use: memory in MiB, CPUs as a fraction.
     *
     * Zero removes a limit and a field left out is left as it stands - so a memory ceiling can be set
     * without saying anything about CPU. Below 64 MiB, or below 0.01 CPUs, is refused rather than stored:
     * nothing euclid runs reaches the point of starting under either, so it is a typo and not a setting.
     *
     * A memory limit is admitted against the account's nodes as it is set: the server adds up what every
     * running application has committed and refuses with HTTP 409 a promise the fleet could not keep,
     * rather than letting it be found out when an instance has nowhere to go.
     *
     * Running instances keep the limit they started under. The ceiling is not lowered under a process
     * that already sized itself for the old one - a JVM's heap is the case this is for, where a lower
     * ceiling than it planned for is an OOM kill waiting for the next busy minute - so a restart is what
     * hands running instances the new figure.
     */
    setApplicationLimits(applicationId: string, limits: {memoryLimitMb?: number; cpuLimit?: number}): Observable<Application> {
        const payload: Record<string, unknown> = {applicationId: applicationId};
        if (limits.memoryLimitMb !== undefined) {
            payload['memoryLimitMb'] = limits.memoryLimitMb;
        }
        if (limits.cpuLimit !== undefined) {
            payload['cpuLimit'] = limits.cpuLimit;
        }
        return this.http.call<Application>(TARGET, 'set-application-limits', payload);
    }

    /**
     * Moves the instances to where placement would put them now.
     *
     * Onto a node that has joined since they were placed, off one holding more than its share for the cores
     * it has, and off one that is drained, no longer live or no longer matches the application's node
     * labels. The manager does this by itself after an instance goes away; this is for every other time - a
     * new node, or a pool that ended up lopsided and was never scaled since.
     *
     * Asking, like restarting: the request is recorded and nothing has moved when it answers. One instance
     * moves per pass, each move stopping one and starting its replacement on the better node, so the pool
     * is at most one instance short while a move is under way and a pool already balanced is left exactly
     * as it is. Nothing else is restarted.
     *
     * Refused with HTTP 400 for a job, since moving one of its runs would start that run again - the
     * server's own refusal, which is what reaches the snackbar.
     */
    rebalanceApplication(applicationId: string): Observable<RebalanceResult> {
        return this.http.call<RebalanceResult>(TARGET, 'rebalance-application', {applicationId: applicationId});
    }

    // -- egress rate limiting ------------------------------------------------------------------

    /**
     * Every outside site this application calls, what it is allowed for each, and how each stands now.
     *
     * A reading rather than a record: the server reports the bucket as of the moment it was asked, so a
     * site nobody drew on for an hour reads full and slots whose lease ran out read free. `defaultLimits`
     * on the answer is what the installation holds an application to when it has no limit of its own.
     */
    listEgressSites(applicationId: string): Observable<EgressSites> {
        return this.http.call<EgressSites>(TARGET, 'list-egress-sites', {applicationId: applicationId});
    }

    /**
     * Sets what this application is allowed for one site, over the installation's default.
     *
     * Only the fields named are changed - the server leaves the rest as the site is held to now - so this
     * takes the changes rather than a whole {@link EgressLimits}, the same bargain
     * {@link updateApplication} strikes. A call naming none of the three would change nothing, so it is
     * refused here rather than sent.
     *
     * `site` is a host name, or {@link EGRESS_ALL_SITES} for everything without a limit of its own. The
     * server raises a `burst` below 1 to 1 and the answer says what it stored.
     */
    setEgressLimit(applicationId: string, site: string, limits: Partial<EgressLimits>): Observable<unknown> {
        const payload: Record<string, unknown> = {applicationId: applicationId, site: site};
        for (const field of ['requestsPerSecond', 'burst', 'concurrent'] as const) {
            if (limits[field] !== undefined) {
                payload[field] = limits[field];
            }
        }
        if (Object.keys(payload).length === 2) {
            return throwError(() => new Error('Name at least one of the rate, the burst or the concurrency.'));
        }
        return this.http.call(TARGET, 'set-egress-limit', payload);
    }

    /**
     * Takes one site back to what the application would be held to without a limit of its own.
     *
     * Which is its `*` entry, or the installation's default. Refused with HTTP 404 for a site that had no
     * limit of its own - there is nothing to remove, and the row says so as "inherited".
     *
     * The bucket is left as it stands. Forgetting the tokens and the slots in flight would let the site be
     * overrun the moment somebody tidied up a limit.
     */
    deleteEgressLimit(applicationId: string, site: string): Observable<unknown> {
        return this.http.call(TARGET, 'delete-egress-limit', {applicationId: applicationId, site: site});
    }

    /**
     * Changes a deployed application, and only what is named.
     *
     * The server reads a field that is absent as "leave it alone", which is why this takes the changes
     * rather than the application: sending a whole application back would set every field to whatever the
     * page happened to be showing.
     */
    updateApplication(applicationId: string, changes: Record<string, unknown>): Observable<Application> {
        return this.http.call<Application>(TARGET, 'update-application', {
            applicationId: applicationId,
            ...changes,
        });
    }

    /** Removes an application. Stop it first - this does not. */
    deleteApplication(applicationId: string): Observable<unknown> {
        return this.http.call(TARGET, 'delete-application', {applicationId: applicationId});
    }

    /** Changes what one application logs at, without restarting or redeploying it. */
    setLogLevel(applicationId: string, level: string): Observable<unknown> {
        return this.http.call(TARGET, 'set-log-level', {applicationId: applicationId, level: level});
    }

    /**
     * Puts an application back under the installation's own logging configuration.
     *
     * An empty level rather than a `reset-log-level` action, because there is no such action: setting no
     * level is what removes the override, and the application follows the configuration as it changes
     * from there on.
     */
    resetLogLevel(applicationId: string): Observable<unknown> {
        return this.setLogLevel(applicationId, '');
    }
}

/** Orders two records by one of their fields, numerically where the field is a number. */
function compare(left: object, right: object, column: string): number {
    const a = (left as unknown as Record<string, unknown>)[column];
    const b = (right as unknown as Record<string, unknown>)[column];
    if (typeof a === 'number' && typeof b === 'number') {
        return a - b;
    }
    return textFrom(a).localeCompare(textFrom(b));
}
