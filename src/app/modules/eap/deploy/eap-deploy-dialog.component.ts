import {Component, Inject, ChangeDetectionStrategy} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {MatButtonModule} from '@angular/material/button';
import {MatCheckboxModule} from '@angular/material/checkbox';
import {
    MAT_DIALOG_DATA,
    MatDialogActions,
    MatDialogClose,
    MatDialogContent,
    MatDialogRef,
    MatDialogTitle,
} from '@angular/material/dialog';
import {MatFormFieldModule} from '@angular/material/form-field';
import {MatIcon} from '@angular/material/icon';
import {MatInputModule} from '@angular/material/input';
import {MatMenuModule} from '@angular/material/menu';
import {MatSelectModule} from '@angular/material/select';
import {MatTooltip} from '@angular/material/tooltip';
import type {Application} from 'euclid-ndk';

import {byteConversion} from '../../../shared/byte-utils.component';
import {bucketNameOf} from '../../esm/service/esm.service';
import {
    DEFAULT_MAX_INSTANCES,
    DEFAULT_MIN_INSTANCES,
    RUNTIMES,
    RUNTIME_JAVA,
    TYPE_JOB,
    TYPE_PROCESS,
} from '../service/eap.service';
import {ARTIFACT_TYPES} from '../service/redeploy';
import {
    cpuProblem,
    isJavaRuntime,
    JAVA_MAX_RAM_PERCENT,
    memoryProblem,
    memoryText,
    parseCpu,
    parseMemory,
} from '../service/resource-limits';

/** The bucket a euclid installation deploys from unless somebody says otherwise. */
export const DEFAULT_ARTIFACT_BUCKET = 'apps';

/** What the declaration picker accepts, which is what the merged document is called. */
const DECLARATION_TYPES = '.json';

/** The sections a declaration may hold - anything else is a misspelling the server would refuse. */
const DECLARATION_SECTIONS = ['version', 'applicationId', 'creates', 'uses'];

/** What the dialog needs to open: the applications already deployed, for the artifact picker. */
export interface DeployDialogData {
    applications: Application[];
}

/** What the dialog answers with, which is everything the deployment is made of. */
export interface DeployRequest {
    applicationId: string;
    runtime: string;
    type: string;
    schedule: string;
    user: string;
    bucket: string;
    artifact: string;
    version: string;
    command: string;
    minInstances: number;
    maxInstances: number;
    memoryLimitMb: number;
    cpuLimit: number;
    /** The build to upload under {@link artifact}, or null to deploy one already in the bucket. */
    file: File | null;
    /** The declaration to store as `<applicationId>.euclid.json`, stamped, or empty for none. */
    declaration: string;
}

/**
 * Deploying an application, as euclid-rui's own deploy dialog does it.
 *
 * Its own component rather than the field-driven {@link ResourceAddDialog}, which is what every other
 * module's create uses and what this used to use. The reason is in that dialog's own note: a module
 * whose create is genuinely more than a form gets one of its own. This one is - three of its fields
 * decide what the others mean. A schedule is a job's and nothing else's; a version is read out of the
 * artifact key until somebody types one of their own; an artifact is either picked from disk and
 * uploaded or named among the builds already deployed. A list of fields can express none of that.
 *
 * Two columns, as rui has them, and for the same reason: what the application **is** on the left - its
 * name, what starts it, whether it stays up - and what it is **made of** on the right, the artifact and
 * the declaration, which are both files in the same bucket and are read together when it is created.
 *
 * Nothing here calls the server. The dialog collects a {@link DeployRequest} and the page that opened
 * it runs the deployment - see {@link import("../service/deploy.js").deployApplication} - so that the
 * snackbar, the error and the reload are the page's, as they are for every other action.
 */
@Component({
    selector: 'eap-deploy-dialog',
    templateUrl: './eap-deploy-dialog.component.html',
    styleUrls: ['./eap-deploy-dialog.component.scss'],
    standalone: true,
    changeDetection: ChangeDetectionStrategy.Eager,
    imports: [
        FormsModule,
        MatDialogTitle,
        MatDialogContent,
        MatDialogActions,
        MatDialogClose,
        MatButtonModule,
        MatCheckboxModule,
        MatFormFieldModule,
        MatIcon,
        MatInputModule,
        MatMenuModule,
        MatSelectModule,
        MatTooltip,
    ],
})
export class EapDeployDialog {

    applicationId = '';
    runtime = RUNTIME_JAVA;
    type = TYPE_PROCESS;
    schedule = '';
    user = '';
    bucket = DEFAULT_ARTIFACT_BUCKET;
    artifact = '';
    version = '';
    command = '';
    minInstances = DEFAULT_MIN_INSTANCES;
    maxInstances = DEFAULT_MAX_INSTANCES;
    memoryLimit = '';
    cpuLimit = '';

    /** The build to upload, when one was picked rather than an artifact named. */
    file: File | null = null;

    /** The declaration, once it has been read and found to be one. */
    declarationName = '';
    declarationSummary = '';
    declarationDocument: Record<string, unknown> | null = null;

    /** Why the last declaration was not taken, until another is picked. */
    declarationError = '';

    /**
     * Set as soon as somebody types a version, and what stops the artifact key from filling it in
     * afterwards: a key edited later must not quietly replace a version somebody chose.
     */
    private versionEdited = false;

    protected readonly runtimes = RUNTIMES;
    protected readonly types = [TYPE_PROCESS, TYPE_JOB];
    protected readonly artifactTypes = ARTIFACT_TYPES;
    protected readonly declarationTypes = DECLARATION_TYPES;
    protected readonly byteConversion = byteConversion;
    protected readonly memoryText = memoryText;

    constructor(
        private readonly dialogRef: MatDialogRef<EapDeployDialog>,
        @Inject(MAT_DIALOG_DATA) public readonly data: DeployDialogData,
    ) {
    }

    // -- what the fields mean to each other ----------------------------------------------------------

    /** Asked by the schedule field, its label and its explanation, so the type is read once. */
    get isJob(): boolean {
        return this.type === TYPE_JOB;
    }

    /**
     * A type that is no longer a job takes its schedule with it.
     *
     * The server refuses a schedule on a process rather than storing one that would never fire, and
     * being refused for a field that is no longer on screen would be a puzzle.
     */
    typeChanged(): void {
        if (!this.isJob) {
            this.schedule = '';
        }
    }

    /**
     * Keeps the version in step with the artifact key, while nobody has typed one of their own.
     *
     * The same rule the server and the CLI use: the first `x.y.z` anywhere in the name. So
     * `orders-1.4.0.jar` fills the field in and a native build called `image-processing` leaves it
     * empty - which is exactly the case that has to be filled in by hand. Cleared rather than left
     * behind when the key stops carrying one, since a version derived from a key that is no longer
     * there belongs to no build.
     */
    artifactChanged(artifact: string): void {
        this.artifact = artifact;
        if (this.versionEdited) {
            return;
        }
        this.version = versionFromName(artifact.trim());
    }

    /** Typing in the version field takes it over - see {@link versionEdited}. */
    versionTyped(version: string): void {
        this.version = version;
        this.versionEdited = true;
    }

    // -- the artifact --------------------------------------------------------------------------------

    /**
     * Takes a build from disk.
     *
     * The key follows the file name unless one was typed, because that is what a person picking
     * `orders-1.4.0.jar` means by it - and it is also what makes the version appear, since the version
     * is read from the key.
     */
    chooseFile(event: Event): void {
        const file = (event.target as HTMLInputElement).files?.[0] ?? null;
        this.file = file;
        if (file && !this.artifact.trim()) {
            this.artifactChanged(file.name);
        }
    }

    clearFile(): void {
        this.file = null;
    }

    /**
     * The builds already deployed, as the picker offers them: one line per application.
     *
     * By application rather than by key, because that is how somebody looking for "the golden record
     * jar" thinks of it - two applications on one build are two lines. Only builds in the bucket this
     * dialog deploys from, since the new application names its artifact by key within that bucket and
     * a key from another one would not be found.
     */
    get existingArtifacts(): Application[] {
        const bucket = this.bucket.trim();
        return this.data.applications
            .filter(application => application.artifactKey
                && (!bucket || bucketNameOf(application.bucketErn) === bucket))
            .sort((left, right) => left.applicationId.localeCompare(right.applicationId));
    }

    /**
     * Uses the artifact of an application deployed already: its key, its version and its runtime.
     *
     * The version exactly as that application has it rather than read back out of the name, because
     * the definition is what a redeploy is measured against and the name may carry nothing. Nothing is
     * uploaded - the bytes are in the bucket already.
     */
    useExisting(application: Application): void {
        this.file = null;
        this.artifact = application.artifactKey;
        this.version = application.version ?? '';
        this.versionEdited = this.version.length > 0;
        if (this.runtimes.includes(application.runtime)) {
            this.runtime = application.runtime;
        }
    }

    // -- the declaration -----------------------------------------------------------------------------

    /** Where the declaration will be stored, which is the key `create-application` reads it by. */
    get declarationKey(): string {
        return this.applicationId.trim() ? `${this.applicationId.trim()}.euclid.json` : '<application-id>.euclid.json';
    }

    /**
     * Reads a declaration, checks it, and keeps it.
     *
     * Checked here rather than left to the server for the reason the whole dialog exists: the
     * declaration is uploaded **before** the application is created, so a file the server will not read
     * would leave a document in the bucket and no application to own it. What is checked is what can be
     * checked without the installation - that it is JSON, that it is version 1, that its sections are
     * the ones that exist, and that it does not belong to somebody else. What it declares is the
     * server's business.
     */
    chooseDeclaration(event: Event): void {
        const file = (event.target as HTMLInputElement).files?.[0] ?? null;
        this.clearDeclaration();
        if (!file) {
            return;
        }
        void file.text().then(text => this.takeDeclaration(file.name, text));
    }

    clearDeclaration(): void {
        this.declarationName = '';
        this.declarationSummary = '';
        this.declarationDocument = null;
        this.declarationError = '';
    }

    private takeDeclaration(name: string, text: string): void {
        let parsed: unknown;
        try {
            parsed = JSON.parse(text);
        } catch (error) {
            this.declarationError = `${name} is not JSON: ${(error as Error).message}`;
            return;
        }
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
            this.declarationError = `${name} is not a JSON object.`;
            return;
        }

        const document = parsed as Record<string, unknown>;
        if (document['version'] !== 1) {
            // Refused rather than defaulted, as the server refuses it: a file with no version is one
            // written against a schema nobody has decided yet.
            this.declarationError = `${name}: version has to be 1.`;
            return;
        }
        const unknownSection = Object.keys(document).find(key => !DECLARATION_SECTIONS.includes(key));
        if (unknownSection) {
            this.declarationError = `${name}: unknown section "${unknownSection}"; expected creates or uses.`;
            return;
        }

        // A declaration that names another application would have its resources recorded against this
        // one, and this one's next reconcile would delete them because they are recorded and not
        // declared. The server says exactly this; saying it here saves an upload.
        const owner = String(document['applicationId'] ?? '');
        const applicationId = this.applicationId.trim();
        if (owner && applicationId && owner !== applicationId) {
            this.declarationError = `${name} belongs to "${owner}", not to "${applicationId}".`;
            return;
        }

        this.declarationName = name;
        this.declarationDocument = document;
        this.declarationSummary = `owns ${countEntries(document['creates'])}, uses ${countEntries(document['uses'])}`;
    }

    // -- limits --------------------------------------------------------------------------------------

    get wantedMemoryMb(): number {
        return parseMemory(this.memoryLimit);
    }

    get wantedCpu(): number {
        return parseCpu(this.cpuLimit);
    }

    /** Why the limits as typed would be refused, in the server's own terms, or empty. */
    get limitsProblem(): string {
        return memoryProblem(this.wantedMemoryMb) || cpuProblem(this.wantedCpu);
    }

    /** What the limits mean, under the limits themselves - including what a JVM is handed. */
    get limitsHint(): string {
        const heap = isJavaRuntime(this.runtime) && this.wantedMemoryMb > 0
            ? ` The JVM gets -XX:MaxRAMPercentage=${JAVA_MAX_RAM_PERCENT} unless its environment sets a heap size.`
            : '';
        return 'Empty for none. Over its memory limit an instance is killed (OOM_KILLED); over its CPU'
            + ' limit it is throttled, never killed.' + heap;
    }

    // -- going through with it -----------------------------------------------------------------------

    /**
     * Whether the deployment can be asked for.
     *
     * The version is required here rather than left to the server, which refuses a create it cannot
     * read one from - and would refuse it *after* the artifact had been uploaded, leaving a build in
     * the bucket and no application to run it.
     */
    get valid(): boolean {
        return this.applicationId.trim().length > 0
            && this.bucket.trim().length > 0
            && this.artifact.trim().length > 0
            && this.version.trim().length > 0
            && this.limitsProblem.length === 0
            && this.declarationError.length === 0;
    }

    deploy(): void {
        if (!this.valid) {
            return;
        }
        const applicationId = this.applicationId.trim();

        // Stamped with the application it belongs to, so the document in the bucket says whose it is
        // rather than relying on the key it happens to be stored under.
        const declaration = this.declarationDocument
            ? JSON.stringify({...this.declarationDocument, applicationId: applicationId}, null, 2)
            : '';

        this.dialogRef.close({
            applicationId: applicationId,
            runtime: this.runtime,
            type: this.type,
            schedule: this.isJob ? this.schedule.trim() : '',
            user: this.user.trim(),
            bucket: this.bucket.trim(),
            artifact: this.artifact.trim(),
            version: this.version.trim(),
            command: this.command.trim(),
            minInstances: Number(this.minInstances),
            maxInstances: Number(this.maxInstances),
            memoryLimitMb: this.wantedMemoryMb,
            cpuLimit: this.wantedCpu,
            file: this.file,
            declaration: declaration,
        } as DeployRequest);
    }
}

/** The first `x.y.z` anywhere in a name, which is the rule the server and the CLI both use. */
function versionFromName(name: string): string {
    return /\d+\.\d+\.\d+/.exec(name)?.[0] ?? '';
}

/** How many resources a declaration section names, across every kind in it. */
function countEntries(section: unknown): number {
    if (typeof section !== 'object' || section === null) {
        return 0;
    }
    return Object.values(section as Record<string, unknown>)
        .reduce<number>((total, entries) => total + (Array.isArray(entries) ? entries.length : 0), 0);
}
