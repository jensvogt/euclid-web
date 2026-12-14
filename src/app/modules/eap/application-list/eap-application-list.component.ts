import {Component, inject, ChangeDetectionStrategy} from '@angular/core';
import {MatDialogConfig} from '@angular/material/dialog';
import {MatTabsModule} from '@angular/material/tabs';
import {catchError, of} from 'rxjs';
import type {Application, RebalanceResult} from 'euclid-ndk';

import {Page} from '../../../services/euclid-http.service';
import {dateConversion} from '../../../shared/date-utils.component';
import {EuclidListComponent} from '../../../shared/list/euclid-list.component';
import {EUCLID_LIST_IMPORTS} from '../../../shared/list/list-imports';
import {ListFeature} from '../../../shared/list/list-feature';
import {textOf} from '../../../shared/resource-add/resource-add.component';
import {EsmService} from '../../esm/service/esm.service';
import {
    DeployDialogData,
    DeployRequest,
    EapDeployDialog,
} from '../deploy/eap-deploy-dialog.component';
import {
    DEFAULT_MAX_INSTANCES,
    DEFAULT_MIN_INSTANCES,
    EapService,
    KIND_JOBS,
    KIND_SERVICES,
    LOG_LEVELS,
    RUNTIMES,
    RUNTIME_JAVA,
    STATE_RUNNING,
    TYPE_JOB,
} from '../service/eap.service';
import {deployApplication} from '../service/deploy';
import {deployArtifact, redeployFields, redeployTitle} from '../service/redeploy';
import {applyScaleAndLimits, scaleAndLimitFields} from '../service/scale-and-limits';
import {eapApplicationListFeature} from './state/eap-application-list.state';

/**
 * How wide the deploy dialog is: wider than the dialogs that are one column of fields, because this
 * one is two - see its stylesheet for why it is two.
 */
const DEPLOY_DIALOG_WIDTH = '1080px';
const DEPLOY_DIALOG_MAX_WIDTH = '94vw';

/**
 * How many deployed applications the artifact picker offers.
 *
 * All of them, in practice: an installation with more applications than this has an artifact picker
 * that is a list to scroll rather than one to read, and the key can still be typed.
 */
const EXISTING_ARTIFACT_LIMIT = 500;

/**
 * What each tab's table shows, as two fixed arrays.
 *
 * Held as constants and handed over whole, because `mat-table` takes its column list by reference: a
 * list built per change-detection pass is a new list every pass, and the table rebuilds itself on each
 * one. The difference between them is the point of the split - a job has no desired state worth
 * showing, since it is started by its schedule or by hand and then finishes, so "asked to be RUNNING"
 * would read as a fault for every job between runs. What a job's row wants in its place is when the
 * schedule next fires.
 */
const SERVICE_COLUMNS = [
    'applicationId', 'runtime', 'version', 'state', 'desiredState', 'instances', 'logLevel', 'modified', 'actions',
];
const JOB_COLUMNS = [
    'applicationId', 'runtime', 'version', 'state', 'schedule', 'nextRun', 'instances', 'logLevel', 'actions',
];

/** The deployed applications, and how many instances are currently answering for each. */
@Component({
    selector: 'eap-application-list',
    templateUrl: './eap-application-list.component.html',
    styleUrls: ['../../../shared/list/list.component.scss'],
    standalone: true,
    changeDetection: ChangeDetectionStrategy.Eager,
    imports: [EUCLID_LIST_IMPORTS, MatTabsModule],
})
export class EapApplicationListComponent extends EuclidListComponent<Application> {

    override readonly feature: ListFeature<Application> = eapApplicationListFeature;
    override columns: string[] = SERVICE_COLUMNS;

    /**
     * What a sortable column is called on the record, where the two differ.
     *
     * The sort is done in the service, over the fields of what came back - see
     * {@link EapService.listApplications} - so a column named for what it says has to be mapped to the
     * field it says it from, or the sort silently orders by nothing.
     */
    protected override readonly sortFields: Record<string, string> = {nextRun: 'nextRunAt'};

    protected readonly dateConversion = dateConversion;
    protected readonly STATE_RUNNING = STATE_RUNNING;
    protected readonly TYPE_JOB = TYPE_JOB;

    /** The two tabs, for the bar that switches them. */
    protected readonly services = KIND_SERVICES;
    protected readonly jobs = KIND_JOBS;

    /** The artifact's bucket is ESM's, so putting a build there is ESM's call rather than EAP's. */
    private readonly esmService = inject(EsmService);

    constructor(private readonly eapService: EapService) {
        super();
        this.kind = KIND_SERVICES;
    }

    // -- services and jobs ---------------------------------------------------------------------------

    /** Which half is on screen, for the tab bar and for the heading over it. */
    get jobsShown(): boolean {
        return this.kind === KIND_JOBS;
    }

    /** What this tab's rows are called, which is what the count in the heading counts. */
    get kindLabel(): string {
        return this.jobsShown ? 'Jobs' : 'Services';
    }

    /**
     * Switches tabs, which is switching listings.
     *
     * Back to the first page, as a new search is: page three of the services says nothing about the
     * jobs. The search text survives - looking for `export-` is a question worth asking of either half -
     * and so does the sort, since both tables carry the columns it is likely to be on.
     */
    showKind(kind: string): void {
        if (this.kind === kind) {
            return;
        }
        this.kind = kind;
        this.columns = kind === KIND_JOBS ? JOB_COLUMNS : SERVICE_COLUMNS;
        this.pageIndex = 0;
        this.load();
    }

    /**
     * When the schedule next starts a job, as a reading rather than a promise.
     *
     * Empty is a job with no schedule, which runs when somebody runs it - not a job fifty years
     * overdue, which is what the epoch would read as. The server works the cron expression out in UTC
     * and answers with an instant; it is shown here in the browser's own time, as every other date is.
     */
    nextRun(application: Application): string {
        return application.nextRunAt ? dateConversion(application.nextRunAt) : 'On demand';
    }

    /**
     * Deploys a new application, through a dialog of its own.
     *
     * Not the field-driven dialog every other module's create uses: three of these fields decide what
     * the others mean - a schedule belongs to a job, a version is read out of the artifact key, an
     * artifact is uploaded or named among the builds already deployed - and a list of fields can
     * express none of that. See {@link EapDeployDialog}.
     *
     * The applications are read first, and all of them rather than the page on screen: the dialog
     * offers the builds already deployed, and a job's artifact is as likely to be wanted from the
     * services tab as from the jobs one.
     */
    createApplication(): void {
        // The picker is a convenience, so a listing that fails opens the dialog without one rather
        // than stopping a deployment that does not need it: the artifact key can always be typed.
        this.eapService.listApplications('', EXISTING_ARTIFACT_LIMIT)
            .pipe(catchError(() => of({total: 0, items: []} as Page<Application>)))
            .subscribe(page => this.askToDeploy(page.items));
    }

    /** The dialog itself, and what is done with what it answers. */
    private askToDeploy(applications: Application[]): void {
        const dialogConfig = new MatDialogConfig();
        dialogConfig.disableClose = true;
        dialogConfig.autoFocus = true;
        dialogConfig.width = DEPLOY_DIALOG_WIDTH;
        dialogConfig.maxWidth = DEPLOY_DIALOG_MAX_WIDTH;
        dialogConfig.data = {applications: applications} as DeployDialogData;

        this.dialog.open(EapDeployDialog, dialogConfig).afterClosed()
            .subscribe((request: DeployRequest | undefined) => {
                if (request) {
                    this.run(
                        deployApplication(this.eapService, this.esmService, this.snackBar, request),
                        'Application deployed, stopped - start it when you are ready',
                    );
                }
            });
    }

    /**
     * Asks for the application to start or stop.
     *
     * Asking is all it does: the desired state changes and the manager acts on it, so the row will still say
     * STOPPED until the next reload picks up what actually happened.
     */
    toggleApplication(application: Application): void {
        const running = application.state === STATE_RUNNING;
        this.run(
            running
                ? this.eapService.stopApplication(application.applicationId)
                : this.eapService.startApplication(application.applicationId),
            running ? 'Stop requested' : 'Start requested',
        );
    }

    /**
     * A new build of the same application: a local file, or an artifact already in its bucket.
     *
     * The same dialog the details page offers, and the fields follow euclid-rui's - see
     * {@link import("../service/redeploy.js").redeployFields}.
     */
    redeploy(application: Application): void {
        this.addThen(
            redeployTitle(application),
            redeployFields(application),
            values => deployArtifact(this.eapService, this.esmService, this.snackBar, application, values),
            'Redeploy requested',
            'Redeploy',
        );
    }

    /**
     * How big the pool may be, and what one instance of it may use.
     *
     * One dialog for the four, because they are one decision: a ceiling of ten instances at 2 GiB each
     * is a promise of 20 GiB from the fleet, and the server checks it that way - raising the floor is
     * admitted against the memory limit, so the two cannot usefully be set apart.
     *
     * Neither half restarts anything. The pool is moved toward its new bounds on the next reconcile, and
     * a changed memory or CPU ceiling reaches an instance when that instance next starts: a process that
     * sized itself for the old ceiling - a JVM's heap, say - is not squeezed under a lower one behind its
     * back. Restart is how running instances are handed the new figures.
     */
    setScaleAndLimits(application: Application): void {
        this.addThen(
            'Scale and limits of ' + application.applicationId,
            scaleAndLimitFields(application),
            values => applyScaleAndLimits(this.eapService, application, values),
            'Scale and limits changed',
            'Save',
        );
    }

    /**
     * Asks for the instances to be moved to where placement would put them now.
     *
     * Behind a confirmation because it restarts instances, one at a time: each move stops one and starts
     * its replacement on the better node, so the pool runs at most one instance short while that happens.
     * Worth a nod rather than a dialog - there is nothing to fill in, and a pool that is already balanced
     * is left exactly as it is.
     *
     * What comes back says whether the request was recorded, not that anything has moved, so the snackbar
     * reports that rather than claiming the pool has been spread. A job is refused by the server with its
     * own sentence, which lands in the snackbar the way every other refusal does.
     */
    rebalance(application: Application): void {
        this.confirmThen(
            {
                title: 'Rebalance',
                message: `Move ${application.applicationId}'s instances to where placement would put them now?`
                    + ' One moves at a time, each stopping an instance and starting its replacement on the'
                    + ' better node, so the pool runs at most one short while it happens. A pool that is'
                    + ' already balanced is left as it is.',
                confirm: 'Rebalance',
            },
            this.eapService.rebalanceApplication(application.applicationId),
            (result: RebalanceResult) => result.rebalancing
                ? `Rebalance requested, with ${result.instances} instances running`
                : 'The server did not start a rebalance',
        );
    }

    /** Changes what one application logs at, without restarting or redeploying it. */
    setLogLevel(application: Application): void {
        this.addThen(
            'Log level for ' + application.applicationId,
            [{
                name: 'level',
                label: 'Level',
                type: 'select',
                options: LOG_LEVELS,
                value: application.logLevel || 'info',
            }],
            values => this.eapService.setLogLevel(application.applicationId, textOf(values['level'])),
            'Log level changed',
        );
    }

    resetLogLevel(application: Application): void {
        this.run(this.eapService.resetLogLevel(application.applicationId), 'Log level reset');
    }

    /** Deleting does not stop it first, so the confirmation says so when it is still running. */
    deleteApplication(application: Application): void {
        this.confirmThen(
            {
                title: 'Delete application',
                message: application.state === STATE_RUNNING
                    ? `${application.applicationId} is running, and deleting does not stop it. Stop it first.`
                    : `Delete ${application.applicationId}? This cannot be undone.`,
            },
            this.eapService.deleteApplication(application.applicationId),
            'Application deleted',
        );
    }

    /** Where the instances are answering, for the tooltip on the instance count. */
    endpoints(application: Application): string {
        const endpoints = application.endpoints ?? [];
        if (endpoints.length === 0) {
            return 'No instances answering';
        }
        return endpoints.map(endpoint => `pid ${endpoint.pid} on port ${endpoint.httpPort}`).join(', ');
    }
}
