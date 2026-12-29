import {Component, ChangeDetectionStrategy} from '@angular/core';

import {dateConversion} from '../../../shared/date-utils.component';
import {EuclidListComponent} from '../../../shared/list/euclid-list.component';
import {EUCLID_LIST_IMPORTS} from '../../../shared/list/list-imports';
import {ListFeature} from '../../../shared/list/list-feature';
import {
    canRestartModule,
    canStartModule,
    canStopModule,
    EmmService,
    isUnwell,
    MAX_WORKER_THREADS,
    ModuleRow,
    stateReasonText,
} from '../service/emm.service';
import {emmModuleListFeature} from './state/emm-module-list.state';
import {textOf} from '../../../shared/resource-add/resource-add.component';

/**
 * The module registry euclid-mgr works from: this installation's own modules, and what is up.
 *
 * euclid's modules and nothing else. "Module" is wider to the manager - an application pool and a
 * transfer server are things it runs too, and they come back in the same `list-modules` answer under
 * their runtime names - but those have their own pages, and most of what this one offers is refused for
 * them: an application's desired state belongs to EAP and a transfer server's to ETS, so anything
 * recorded here would be undone on the manager's next reconcile. They are filtered out in the service -
 * see `listModulePage`.
 *
 * Every control here is a *request*. The manager reconciles a second or so later, so a row still reads
 * the way it did until the list is read again - which is what the snackbar says rather than claiming the
 * pool has already changed.
 */
@Component({
    selector: 'emm-module-list',
    templateUrl: './emm-module-list.component.html',
    styleUrls: ['../../../shared/list/list.component.scss'],
    standalone: true,
    changeDetection: ChangeDetectionStrategy.Eager,
    imports: [EUCLID_LIST_IMPORTS],
})
export class EmmModuleListComponent extends EuclidListComponent<ModuleRow> {

    override readonly feature: ListFeature<ModuleRow> = emmModuleListFeature;
    override readonly columns = ['name', 'state', 'instances', 'threads', 'autoRestart', 'created', 'modified', 'actions'];

    /**
     * `list-modules` takes no search text, so the box filters what arrived - see
     * {@link import("../service/emm.service.js").EmmService.listModulePage}. The match types are still
     * offered, because the client honours all four.
     */
    protected readonly dateConversion = dateConversion;

    /** What the state column says about a row, and what the details page goes by too - see the service. */
    protected readonly unwell = isUnwell;
    protected readonly stateTooltip = stateReasonText;
    protected readonly canStart = canStartModule;
    protected readonly canStop = canStopModule;
    protected readonly canRestart = canRestartModule;

    constructor(private readonly emmService: EmmService) {
        super();
    }

    /** What is up against the ceiling the autoscaler may grow to, as the EAP application list writes it. */
    instanceText(module: ModuleRow): string {
        return `${module.runningInstances} / ${module.maxInForce}`;
    }

    /** The threads each instance runs with, where somebody has said - the module's own default otherwise. */
    threadText(module: ModuleRow): string {
        return module.desiredThreads > 0 ? String(module.desiredThreads) : 'default';
    }

    toggleModule(module: ModuleRow): void {
        if (module.desiredStopped) {
            this.run(this.emmService.startModule(module.name), 'Start requested');
            return;
        }
        this.confirmThen(
            {
                title: 'Stop ' + module.name,
                message: `Stop ${module.name}? Its instances are stopped on the manager's next reconcile, and`
                    + ' nothing starts them again until somebody does.',
                confirm: 'Stop',
            },
            this.emmService.stopModule(module.name),
            'Stop requested',
        );
    }

    /**
     * Cycles every instance of a module.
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
        this.addThen(
            'Worker threads for ' + module.name,
            [
                {
                    name: 'threads',
                    label: 'Threads per instance',
                    type: 'number',
                    required: true,
                    value: module.desiredThreads > 0 ? module.desiredThreads : 1,
                    hint: `1 to ${MAX_WORKER_THREADS}. A thread count is fixed when a process starts, so this`
                        + ' reaches an instance only when the manager next cycles it.',
                },
            ],
            values => this.emmService.setThreads(module.name, Number(textOf(values['threads']))),
            'Threads set - each instance takes it when it is next started',
            'Set',
        );
    }
}
