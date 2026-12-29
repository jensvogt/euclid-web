import {ChangeDetectionStrategy, Component, inject, OnDestroy, OnInit} from '@angular/core';
import {AsyncPipe} from '@angular/common';
import {ActivatedRoute, RouterLink} from '@angular/router';
import {CdkCopyToClipboard} from '@angular/cdk/clipboard';
import {MatIconButton} from '@angular/material/button';
import {MatCard, MatCardContent, MatCardHeader} from '@angular/material/card';
import {MatDivider} from '@angular/material/divider';
import {MatIcon} from '@angular/material/icon';
import {MatMenuModule} from '@angular/material/menu';
import {MatTableModule} from '@angular/material/table';
import {MatTooltip} from '@angular/material/tooltip';
import {Store} from '@ngrx/store';
import {interval, Observable, Subscription} from 'rxjs';
import type {ModuleInstance} from 'euclid-ndk';

import {dateConversion} from '../../../shared/date-utils.component';
import {FooterComponent} from '../../../shared/footer/footer.component';
import {autoReloadPeriod} from '../../../shared/list/euclid-list.component';
import {EuclidResourceComponent} from '../../../shared/resource/euclid-resource.component';
import {textOf} from '../../../shared/resource-add/resource-add.component';
import {
    canRestartModule,
    canStartModule,
    canStopModule,
    EmmService,
    INSTANCE_RUNNING,
    isUnwell,
    LOG_LEVELS,
    MAX_WORKER_THREADS,
    ModuleRow,
    ModuleThreads,
    RunningInstance,
    stateReasonText,
} from '../service/emm.service';
import {emmModuleDetailsActions, emmModuleDetailsSelectors} from './state/emm-module-details.state';

/** What an instance reports when it has never reported - see euclid-ndk's note on EMM's -1. */
const NOT_REPORTED = -1;

/**
 * One module of the registry: what the manager was told to run, and the processes it has for it.
 *
 * The instances are why this page exists. The list can say how many are up and no more, and "which pid,
 * on which host, restarted how often, and what is it telling the autoscaler about itself" is the question
 * somebody looking at a pool that will not grow actually has. All of it arrives in the same `list-modules`
 * answer the list is built from, so the page costs one read of the registry and one of the thread count.
 *
 * Every control here is a *request*, as on the list: the manager reconciles a second or so later, so the
 * page still reads the way it did until it is read again.
 */
@Component({
    selector: 'emm-module-details',
    templateUrl: './emm-module-details.component.html',
    styleUrls: ['../../../shared/resource/details.component.scss'],
    standalone: true,
    changeDetection: ChangeDetectionStrategy.Eager,
    imports: [
        MatCard,
        MatCardHeader,
        MatCardContent,
        MatIconButton,
        MatIcon,
        MatTooltip,
        MatMenuModule,
        MatDivider,
        MatTableModule,
        CdkCopyToClipboard,
        RouterLink,
        AsyncPipe,
        FooterComponent,
    ],
})
export class EmmModuleDetailsComponent extends EuclidResourceComponent implements OnInit, OnDestroy {

    module$!: Observable<ModuleRow | null>;
    error$!: Observable<string | null>;

    /**
     * What `get-threads` last answered, held rather than piped.
     *
     * A field because the menu item needs it: a template action expression cannot carry a pipe, so
     * `setThreads` could not be handed `threads$ | async` to prefill its dialog with. Null while the
     * first read is in flight, and after one that failed - see the state slice.
     */
    threads: ModuleThreads | null = null;

    readonly instanceColumns = ['instanceId', 'pid', 'host', 'state', 'httpPort', 'restartCount', 'load', 'started'];

    /** The module this page is about, by name - which is what every EMM action takes. */
    name = '';

    protected readonly dateConversion = dateConversion;
    protected readonly unwell = isUnwell;
    protected readonly stateTooltip = stateReasonText;
    protected readonly canStart = canStartModule;
    protected readonly canStop = canStopModule;
    protected readonly canRestart = canRestartModule;

    private readonly store = inject(Store);
    private readonly route = inject(ActivatedRoute);
    private readonly emmService = inject(EmmService);

    private updateSubscription: Subscription | undefined;
    private threadsSubscription: Subscription | undefined;

    ngOnInit(): void {
        this.name = this.route.snapshot.paramMap.get('name') ?? '';
        this.module$ = this.store.select(emmModuleDetailsSelectors.selectModule);
        this.error$ = this.store.select(emmModuleDetailsSelectors.selectError);
        this.threadsSubscription = this.store.select(emmModuleDetailsSelectors.selectThreads)
            .subscribe((threads: ModuleThreads | null) => this.threads = threads);
        this.load();
        this.updateSubscription = interval(autoReloadPeriod()).subscribe(() => this.load());
    }

    ngOnDestroy(): void {
        this.updateSubscription?.unsubscribe();
        this.threadsSubscription?.unsubscribe();
    }

    override load(): void {
        if (!this.name) {
            return;
        }
        this.lastUpdate = new Date();
        this.store.dispatch(emmModuleDetailsActions.load({name: this.name}));
    }


    // -- what the registry says ----------------------------------------------------------------------

    /** What is up against the ceiling the autoscaler may grow to, as the list writes it. */
    instanceText(module: ModuleRow): string {
        return `${module.runningInstances} / ${module.maxInForce}`;
    }

    /**
     * A limit as it stands, saying so when something else has been asked for and not yet reconciled.
     *
     * That gap is what somebody who has just scaled a pool is waiting on, and showing only the standing
     * value would hide it: `set-instances` writes a desired limit which the manager applies on its next
     * pass, so for a second or so the two differ.
     */
    limitText(standing: number, desired: number): string {
        return desired >= 0 && desired !== standing ? `${standing} \u2192 ${desired} pending` : String(standing);
    }

    /**
     * The worker threads each instance runs with, and where that count comes from.
     *
     * `get-threads` is the only thing that knows: a count set through EMM is in the registry, one from
     * `euclid.modules.<name>.threads` is in the configuration, and a module that has neither uses the
     * default compiled into its own `main()`, which cannot be read from outside at all. When that read
     * failed - an older server has no such action - the field falls back to what the registry holds.
     */
    threadText(module: ModuleRow): string {
        const threads = this.threads;
        if (!threads) {
            return module.desiredThreads > 0 ? `${module.desiredThreads} (set through EMM)` : 'module default';
        }
        if (threads.threads === null || threads.threads < 0) {
            return 'module default';
        }
        return `${threads.threads} (${threads.source})`;
    }

    /** The level this module logs at, where somebody has set one over the installation's configuration. */
    logLevelText(module: ModuleRow): string {
        return module.logLevel || 'installation configuration';
    }


    // -- what the processes say ------------------------------------------------------------------------

    /** An instance that is not up, which the pool still counts as a member until the manager clears it. */
    unwellInstance(instance: ModuleInstance): boolean {
        return instance.state !== INSTANCE_RUNNING;
    }

    /** The listener this instance was given, for a module that has one. 0 means it has none. */
    portText(instance: ModuleInstance): string {
        return instance.httpPort > 0 ? String(instance.httpPort) : '-';
    }

    /**
     * What the instance says about its own load, which is the whole of what the autoscaler acts on.
     *
     * The manager cannot observe either figure - an instance writes them about itself through
     * `reportLoad` - so -1 means it has never said, which is a different thing from saying it has nothing
     * to do. A module that does not report, or an SDK too old to know how, reads "not reported" here, and
     * that is the answer to "why is this pool not growing".
     */
    loadText(instance: ModuleInstance): string {
        if (instance.utilisation === NOT_REPORTED && instance.backlog === NOT_REPORTED) {
            return 'not reported';
        }
        const used = instance.utilisation === NOT_REPORTED ? '-' : `${instance.utilisation}%`;
        const waiting = instance.backlog === NOT_REPORTED ? '-' : String(instance.backlog);
        return `${used}, ${waiting} waiting`;
    }

    /** When the process now in the slot started - not the slot's own age, which outlives it. */
    startedText(instance: ModuleInstance): string {
        const started = (instance as RunningInstance).started;
        return started ? dateConversion(started) : '-';
    }

    /** What an instance is doing that no request waits on, which scale-down passes over. */
    backgroundText(instance: ModuleInstance): string {
        return instance.backgroundTasks > 0 ? `${instance.backgroundTasks} background tasks` : '';
    }


    // -- asking the manager for something --------------------------------------------------------------

    toggleModule(module: ModuleRow): void {
        if (module.desiredStopped) {
            this.run(this.emmService.startModule(module.name), 'Start requested');
            return;
        }
        this.confirmThen(
            {
                title: 'Stop ' + module.name,
                message: `Stop ${module.name}? Its ${module.runningInstances} running instances are stopped on`
                    + " the manager's next reconcile, and nothing starts them again until somebody does.",
                confirm: 'Stop',
            },
            this.emmService.stopModule(module.name),
            'Stop requested',
        );
    }

    /**
     * Cycles every instance of the module.
     *
     * Behind a confirmation because it is a service interruption: the manager restarts one instance per
     * reconcile tick, so a pool of one is down for a moment and a pool of several is short-handed for a
     * few seconds.
     */
    restartModule(module: ModuleRow): void {
        this.confirmThen(
            {
                title: 'Restart ' + module.name,
                message: `Restart every instance of ${module.name}? The manager cycles them one per tick,`
                    + ' so a module running one instance is down while it comes back.',
                confirm: 'Restart',
            },
            this.emmService.restartModule(module.name),
            'Restart requested',
        );
    }

    /**
     * Sets the floor and the ceiling the autoscaler works between.
     *
     * Both fields start at what is in force - the limit asked for where one is pending, the one standing
     * otherwise - so two changes in a row do not both compute from the same starting point.
     */
    scaleModule(module: ModuleRow): void {
        this.addThen(
            'Scale ' + module.name,
            [
                {
                    name: 'minInstances',
                    label: 'Min instances',
                    type: 'number',
                    required: true,
                    value: module.minInForce,
                    hint: 'What the manager keeps running. 0 lets the pool drain away when idle, and nothing starts it again.',
                },
                {
                    name: 'maxInstances',
                    label: 'Max instances',
                    type: 'number',
                    required: true,
                    value: module.maxInForce,
                    hint: 'As far as the autoscaler may grow it. One or more, and not below the floor.',
                },
            ],
            values => this.emmService.setInstances(
                module.name,
                Number(textOf(values['minInstances'])),
                Number(textOf(values['maxInstances'])),
            ),
            'Limits set - the manager grows or shrinks the pool on its next reconcile',
            'Apply',
        );
    }

    /** Sets the worker threads each instance runs with. Takes effect as the manager cycles the pool. */
    setThreads(module: ModuleRow): void {
        const current = this.threads?.threads ?? (module.desiredThreads > 0 ? module.desiredThreads : 1);
        this.addThen(
            'Worker threads for ' + module.name,
            [
                {
                    name: 'threads',
                    label: 'Threads per instance',
                    type: 'number',
                    required: true,
                    value: current > 0 ? current : 1,
                    hint: `1 to ${MAX_WORKER_THREADS}. A thread count is fixed when a process starts, so this`
                        + ' reaches an instance only when the manager next cycles it.',
                },
            ],
            values => this.emmService.setThreads(module.name, Number(textOf(values['threads']))),
            'Threads set - each instance takes it when it is next started',
            'Set',
        );
    }

    /**
     * Sets the level this module logs at, without restarting anything.
     *
     * The one control here that reaches a running process as it stands: the manager applies it to the
     * module's own log channel on its next reconcile, and nothing is interrupted.
     */
    setLogLevel(module: ModuleRow): void {
        this.addThen(
            'Log level for ' + module.name,
            [
                {
                    name: 'logLevel',
                    label: 'Level',
                    type: 'select',
                    required: true,
                    options: LOG_LEVELS,
                    value: module.logLevel || 'info',
                    hint: 'Applied to the module\'s own log channel on the next reconcile, without a restart.'
                        + ' `off` is a level: taking the setting back is the reset below.',
                },
            ],
            values => this.emmService.setLogLevel(module.name, textOf(values['logLevel'])),
            'Log level set',
            'Set',
        );
    }

    /**
     * Puts the module back under the installation's own logging configuration.
     *
     * Not the same as setting it to whatever that configuration says now: this removes the override, so
     * the module follows the configuration as it changes from here on.
     */
    resetLogLevel(module: ModuleRow): void {
        this.run(this.emmService.resetLogLevel(module.name), 'Back under the installation\'s logging configuration');
    }
}
