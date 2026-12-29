import {Injectable} from '@angular/core';
import {map, mergeMap, Observable, of, throwError} from 'rxjs';
import type {Module, ModuleInstance} from 'euclid-ndk';

import {EuclidHttpService, Page} from '../../../services/euclid-http.service';
import {matchesLocally} from '../../../shared/list/match-type';

export const TARGET = 'emm';

/** What an instance's `state` reads while it is up, which is what counts towards a running pool. */
export const INSTANCE_RUNNING = 'RUNNING';

/** An instance the kernel's OOM killer ended. Told apart from a crash: the remedy is memory, not a restart. */
export const INSTANCE_OOM_KILLED = 'OOM_KILLED';

/**
 * What a module's pool is doing, as the list reports it.
 *
 * Not the server's own `desiredState`, which says what it is *meant* to be doing: these four are that
 * judged against what is actually up, which is the thing somebody opening the page is checking.
 */
export const STATE_RUNNING = 'RUNNING';
export const STATE_STOPPED = 'STOPPED';
export const STATE_DISABLED = 'DISABLED';
export const STATE_OOM_KILLED = 'OOM_KILLED';

/** EMD on a MongoDB installation: down because the documents are in the database, not because of a fault. */
export const STATE_NOT_USED = 'NOT USED';

/** Why `desiredState` is STOPPED, when the reason is that the module is simply not the backend in use. */
const REASON_DATABASE_BACKEND = 'database-backend';

/** What `set-threads` accepts, which the server refuses outside - see `kMaxWorkerThreads`. */
export const MAX_WORKER_THREADS = 256;

/** The one module that cannot be stopped: there would be nothing left to start it again. */
export const REGISTRY_MODULE = 'emm';

/**
 * What `list-modules` sends on top of what euclid-ndk declares.
 *
 * The server has sent `desiredState` and `desiredStateReason` since it gained them - see
 * `EmmServer.cpp`, where the list response is built - and euclid-ndk's {@link Module} has neither. They
 * matter here because they are what the pool is judged against: without them EMD on a MongoDB
 * installation reads as a module that should be up and is not, which is the one row on this page that
 * would always look broken.
 */
interface RegisteredModule extends Module {
    desiredState?: string;
    desiredStateReason?: string;
}

/**
 * One module as the list shows it: what the registry holds, with the four figures it does not hold.
 *
 * Worked out here rather than in the template because they are what the table sorts on, and a sort reads
 * fields off the row. `runningInstances` is counted rather than taken from the answer: `list-modules`
 * sends the instance array and no count, and an instance in the array is not necessarily up - a crashed
 * or OOM-killed one is still a member of the pool until the manager clears it.
 */
export interface ModuleRow extends Module {
    runningInstances: number;
    /** The limits in force: what was asked for where something was, and what stands otherwise. */
    minInForce: number;
    maxInForce: number;
    /** {@link STATE_RUNNING} and the rest - what the State column says. */
    state: string;
    /** Why it is not running, in the server's words, for the cases where that is worth saying. */
    stateReason: string;
}

/**
 * What `list-modules` sends for an instance on top of what euclid-ndk declares.
 *
 * `started` is when the process now in the slot started, which is what uptime is counted from, and empty
 * when nothing is running or the start is not known. Not the same as `created`, which belongs to the
 * slot and outlives every process that has been in it - so a long-lived instance that crashed and came
 * back an hour ago reads an hour here and a week there, and the hour is the useful one.
 */
export interface RunningInstance extends ModuleInstance {
    started?: string;
}

/**
 * The levels a module may be told to log at, as `set-log-level` takes them.
 *
 * The same seven EAP offers for an application, because it is the same channel machinery underneath.
 * `off` is a level here rather than the absence of one - taking a level back is `reset-log-level`, which
 * puts the module under the installation's own configuration again.
 */
export const LOG_LEVELS = ['trace', 'debug', 'info', 'warning', 'error', 'fatal', 'off'];

/**
 * What `get-threads` answers: the count in force, where it came from, and what it would cost to apply.
 *
 * **Not wrapped by euclid-ndk**, which has `setThreads` and no getter - so the action name and the shape
 * here are read from the server rather than from the SDK. `threads` is null when nothing has been said
 * anywhere and the module uses the default compiled into its own `main()`, which is 8 for some and 2 for
 * most and is not knowable from outside. `source` is `set-threads`, `configuration` or `module default`.
 *
 * `runningInstances` is the pool the server counted - every instance it holds for the module, not only
 * the ones up - so it says how many processes have to be cycled before all of them run with the count: a
 * measure of what a change will cost, not of what it has done.
 */
export interface ModuleThreads {
    name: string;
    threads: number | null;
    source: string;
    runningInstances: number;
}

/**
 * EMM - euclid's module registry: what the manager is running, and where.
 *
 * The shapes come from euclid-ndk as type-only imports, as every other module's do: euclid 0.18 wraps
 * EMM, so what this file declared by hand until then is now the SDK's to keep in step with the server.
 */
@Injectable({providedIn: 'root'})
export class EmmService {

    constructor(private readonly http: EuclidHttpService) {
    }

    /**
     * Every module the manager knows, each with its instances.
     *
     * One answer for the installation rather than one per module: the instances come with it, which is
     * what lets a page about one application find its own without a second request.
     */
    listModules(): Observable<Module[]> {
        return this.http.all<Module>(TARGET, 'list-modules', 'modules');
    }

    /**
     * The installation's own modules as a page of rows, searched, sorted and cut up here.
     *
     * All of it client-side, because `list-modules` takes no prefix, no sort and no page: it answers with
     * the whole registry in one response, which is a dozen rows. The same thing the EAG route list does
     * with `list-routes`, and for the same reason.
     *
     * Core modules only. "Module" is wider to the manager than to anybody reading this page - an
     * application pool and a transfer server are things it runs too, and they arrive in the same answer
     * under their runtime names - but those belong to their own pages: an application's desired state is
     * EAP's and a transfer server's is ETS's, and EMM refuses most of this page's controls for them.
     * Listing them here would be a page of rows whose buttons mostly do not work, and would bury the ten
     * modules somebody opening the registry came to look at.
     */
    listModulePage(
        prefix = '',
        pageSize = 10,
        pageIndex = 0,
        sortColumn = 'name',
        sortDirection: 'asc' | 'desc' = 'asc',
        matchType = '',
    ): Observable<Page<ModuleRow>> {
        return this.listModules().pipe(
            map((modules: Module[]) => {
                const rows = modules
                    .filter((module: Module) => module.core)
                    .map((module: Module) => rowOf(module))
                    .filter((row: ModuleRow) => matchesLocally(row.name, prefix, matchType));
                const sorted = [...rows].sort((left, right) => compare(left, right, sortColumn));
                if (sortDirection === 'desc') {
                    sorted.reverse();
                }
                return {
                    total: rows.length,
                    items: sorted.slice(pageIndex * pageSize, (pageIndex + 1) * pageSize),
                };
            }),
        );
    }

    /**
     * One module by name, out of the registry.
     *
     * There is no `get-module`: EMM answers with the whole registry in one response and nothing narrower,
     * so a details page reads all of it and picks its row - which is what euclid-ndk's `findModule` does
     * too. A name that is not there is an error rather than an empty page, because the page was opened by
     * a link that named it.
     */
    getModule(name: string): Observable<ModuleRow> {
        return this.listModules().pipe(
            map((modules: Module[]) => modules.find((candidate: Module) => candidate.name === name)),
            mergeMap((module: Module | undefined) => module
                ? of(rowOf(module))
                : throwError(() => new Error(`No module called ${name} is registered.`))),
        );
    }

    /**
     * The worker threads one module's instances run with, and where that count comes from.
     *
     * Read on its own because `list-modules` carries only `desiredThreads` - what somebody asked for
     * through `set-threads`, and -1 or 0 when nobody has. A count that comes from the installation's
     * configuration appears nowhere in the listing, so a module with `euclid.modules.<name>.threads` set
     * would read as "default" on a page that had only the listing to go on.
     */
    getThreads(name: string): Observable<ModuleThreads> {
        return this.http.call<ModuleThreads>(TARGET, 'get-threads', {name: name});
    }

    /**
     * Sets the level this module logs at, which the manager applies to its channel.
     *
     * Takes effect without a restart - the level is the module's `module.<name>` channel rather than
     * anything compiled in. {@link resetLogLevel} is how it goes back under the installation's own
     * configuration; `off` is a level and not that.
     */
    setLogLevel(name: string, level: string): Observable<unknown> {
        return this.http.call(TARGET, 'set-log-level', {name: name, logLevel: level});
    }

    /**
     * Takes the level back, putting the module under the installation's logging configuration again.
     *
     * The same `set-log-level` with nothing in it: the server reads an empty level as "follow
     * `euclid.logging.channels` from here on" rather than as a level of its own, and there is no separate
     * reset action in its table.
     */
    resetLogLevel(name: string): Observable<unknown> {
        return this.http.call(TARGET, 'set-log-level', {name: name, logLevel: ''});
    }

    /**
     * Asks for a module to run again, by clearing what `stopModule` recorded.
     *
     * A request rather than a change: the manager acts on the desired state on its next reconcile, a
     * second or so later, so the row still says STOPPED until the list is read again. Core modules only -
     * an application pool's desired state belongs to EAP and a transfer server's to ETS, and the server
     * refuses this for both rather than having its record undone on the next reconcile.
     */
    startModule(name: string): Observable<unknown> {
        return this.http.call(TARGET, 'start-module', {name: name});
    }

    /** Asks for a module to stay stopped. The registry itself is refused - see {@link REGISTRY_MODULE}. */
    stopModule(name: string): Observable<unknown> {
        return this.http.call(TARGET, 'stop-module', {name: name});
    }

    /**
     * Asks for every instance of a module to be cycled, one per reconcile tick.
     *
     * Allowed for applications and transfer servers as well as core modules, because it changes no desired
     * state - the same instances come straight back, so there is nothing for EAP's or ETS's own reconcile
     * to disagree with. Refused for a module that is stopped: nothing is running to cycle.
     */
    restartModule(name: string): Observable<unknown> {
        return this.http.call(TARGET, 'restart-module', {name: name});
    }

    /**
     * Sets the limits the autoscaler works within.
     *
     * Both at once, because both are what the dialog asks for: the server takes either on its own - an
     * absent field is "leave that one alone" - but a form showing the pair and sending one of them would
     * be a form whose other field did nothing. The pair is checked at the server against what will stand,
     * so a floor above a ceiling is refused rather than stored crossed.
     *
     * A floor of 0 is a value rather than "unset": it lets the pool drain away entirely when idle, and
     * nothing starts it again.
     */
    setInstances(name: string, minInstances: number, maxInstances: number): Observable<unknown> {
        return this.http.call(TARGET, 'set-instances', {
            name: name,
            minInstances: minInstances,
            maxInstances: maxInstances,
        });
    }

    /**
     * Sets how many worker threads each instance runs with, 1 to {@link MAX_WORKER_THREADS}.
     *
     * A thread count is fixed when a process starts, so this takes effect as the manager cycles the pool
     * rather than at once.
     */
    setThreads(name: string, threads: number): Observable<unknown> {
        return this.http.call(TARGET, 'set-threads', {name: name, threads: threads});
    }

    /**
     * Which host each instance of one module is on, keyed by instance.
     *
     * By the module's *runtime name*, not an application ID. A module name is installation-wide and an
     * application ID is not - it is unique only within an account and namespace - so matching on the ID
     * would find nothing for an application deployed since EAP started issuing runtime names, and the
     * wrong namespace's pool for one deployed before.
     */
    hostsOf(runtimeName: string): Observable<Record<string, string>> {
        return this.listModules().pipe(
            map((modules: Module[]) => {
                const module = modules.find((candidate: Module) => candidate.name === runtimeName);
                const hosts: Record<string, string> = {};
                for (const instance of module?.instances ?? []) {
                    hosts[instance.instanceId] = instance.host ?? '';
                }
                return hosts;
            }),
        );
    }
}

/** The registry's row, with the figures the table needs worked out - see {@link ModuleRow}. */
function rowOf(module: Module): ModuleRow {
    const registered = module as RegisteredModule;
    const instances: ModuleInstance[] = module.instances ?? [];
    const running = instances.filter(instance => instance.state === INSTANCE_RUNNING).length;
    const reason = registered.desiredStateReason ?? '';

    return {
        ...module,
        runningInstances: running,
        minInForce: module.desiredMinInstances >= 0 ? module.desiredMinInstances : module.minInstances,
        maxInForce: module.desiredMaxInstances >= 0 ? module.desiredMaxInstances : module.maxInstances,
        state: stateOf(module, instances, running, reason),
        stateReason: reason,
    };
}

/**
 * What the pool is doing, read in the order the answers rule each other out.
 *
 * A module switched off in the manager's configuration is DISABLED whatever else is true of it - nothing
 * is meant to run, so nothing being up is not a fault. OOM_KILLED comes next and is kept apart from
 * STOPPED because the remedy differs: a higher memory limit rather than a start. NOT USED is EMD on an
 * installation whose documents are in MongoDB, which is the one STOPPED that nobody should act on.
 */
function stateOf(module: Module, instances: ModuleInstance[], running: number, reason: string): string {
    if (!module.active) {
        return STATE_DISABLED;
    }
    if (running === 0 && instances.some(instance => instance.state === INSTANCE_OOM_KILLED)) {
        return STATE_OOM_KILLED;
    }
    if (running > 0) {
        return STATE_RUNNING;
    }
    return reason === REASON_DATABASE_BACKEND ? STATE_NOT_USED : STATE_STOPPED;
}

/**
 * Whether a module's state is one to worry about.
 *
 * Judged against what the module is meant to be doing rather than against what it is doing: a module
 * switched off, stopped on purpose, or not in use at all is down for a reason somebody chose, and only a
 * pool that should be up and is not - or one the OOM killer ended - is a fault.
 *
 * Here rather than in a component because the list and the details page have to agree about it: the same
 * module reading as a fault on one page and as fine on the other is the one thing neither may do.
 */
export function isUnwell(module: ModuleRow): boolean {
    return module.state === STATE_OOM_KILLED
        || (module.state !== STATE_RUNNING && !module.desiredStopped && module.active
            && module.state !== STATE_NOT_USED);
}

/** Why a module is not running, where there is something worth saying about it. */
export function stateReasonText(module: ModuleRow): string {
    if (module.state === STATE_NOT_USED) {
        return 'Down because it is not the backend in use - the documents are in MongoDB.';
    }
    if (module.state === STATE_OOM_KILLED) {
        return 'The kernel ended its instances for using too much memory. More memory, rather than a restart.';
    }
    if (module.state === STATE_DISABLED) {
        return 'Not switched on in the manager\'s configuration, so nothing is meant to run.';
    }
    return module.desiredStopped ? 'Somebody asked it to stay stopped.' : '';
}

/**
 * What EMM will accept for this module, so a page can say so before asking rather than by being refused.
 *
 * Start and stop are core modules only - an application pool's desired state belongs to EAP and a
 * transfer server's to ETS - and the registry itself cannot be stopped, since there would be nothing left
 * to start it again. Restart is refused for a module that is stopped: nothing is running to cycle.
 */
export function canStartModule(module: Module): boolean {
    return module.core && module.desiredStopped;
}

export function canStopModule(module: Module): boolean {
    return module.core && !module.desiredStopped && module.name !== REGISTRY_MODULE;
}

export function canRestartModule(module: Module): boolean {
    return !module.desiredStopped;
}

/**
 * Two rows by one column, numbers as numbers.
 *
 * Rather than the text comparison the EAG list makes do with: this table sorts on instance counts, and
 * comparing those as text puts 10 before 9. Ties fall back to the name so that equal rows keep one order
 * from one refresh to the next.
 */
function compare(left: ModuleRow, right: ModuleRow, column: string): number {
    const a = (left as unknown as Record<string, unknown>)[column];
    const b = (right as unknown as Record<string, unknown>)[column];

    let result: number;
    if (typeof a === 'number' && typeof b === 'number') {
        result = a - b;
    } else if (typeof a === 'boolean' && typeof b === 'boolean') {
        result = Number(a) - Number(b);
    } else {
        result = String(a ?? '').localeCompare(String(b ?? ''), undefined, {sensitivity: 'base', numeric: true});
    }
    return result !== 0 || column === 'name' ? result : left.name.localeCompare(right.name);
}
