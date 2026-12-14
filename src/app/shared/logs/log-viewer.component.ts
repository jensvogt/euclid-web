import {Component, ElementRef, Input, OnChanges, OnDestroy, SimpleChanges, ViewChild, inject, ChangeDetectionStrategy} from '@angular/core';
import {AsyncPipe} from '@angular/common';
import {FormsModule} from '@angular/forms';
import {CdkCopyToClipboard} from '@angular/cdk/clipboard';
import {MatButtonModule} from '@angular/material/button';
import {MatCheckboxModule} from '@angular/material/checkbox';
import {MatFormFieldModule} from '@angular/material/form-field';
import {MatIcon} from '@angular/material/icon';
import {MatInputModule} from '@angular/material/input';
import {MatSelectModule} from '@angular/material/select';
import {MatTooltip} from '@angular/material/tooltip';
import {Subscription} from 'rxjs';

import {DEFAULT_LOG_LINES, LogEvent, LogLine, LogStreamService, LogTarget} from './log-stream.service';

/** One instance the picker offers: what the page knows about it, and what the gateway said of it. */
export interface LogInstance {
    instanceId: string;
    host: string;
    state: string;
    /** False for an instance the gateway cannot reach, because its worker node is not connected. */
    available: boolean;
}

/** One line as it is shown: what the gateway sent, and which instance it came from. */
interface ShownLine extends LogLine {
    instanceId: string;
    host: string;
}

/** The backlogs offered, in lines. `DEFAULT_LOG_LINES` among them, as the one that is selected. */
const BACKLOG_CHOICES = [100, DEFAULT_LOG_LINES, 500, 2000];

/** What the view keeps: enough to scroll back through a burst. The server keeps the rest. */
const MAX_ENTRIES = 5000;

/**
 * An application's live log.
 *
 * A watch of its own on {@link LogStreamService}'s one connection, held while Follow is on, so several
 * of these can follow side by side and a page that is not following costs nothing. What it shows is what
 * the gateway sends: a backlog when the watch starts, then lines as they are written, from wherever the
 * instances run - the manager's own host or a worker node.
 *
 * The instances it offers are the ones the page passed in, joined with the ones the gateway acknowledged
 * the watch with. The join is what makes the picker honest: the page knows the pool, the gateway knows
 * which of them it can actually reach, and an instance whose worker is not connected sends nothing at
 * all - said out loud, so its silence is not read as a quiet application.
 *
 * Following is deliberately not automatic. A log is the one view here that costs the server real work
 * per watcher - a tail open on every node an application runs on - so it starts when somebody asks for
 * it and stops when they leave the page.
 */
@Component({
    selector: 'log-viewer',
    templateUrl: './log-viewer.component.html',
    styleUrls: ['./log-viewer.component.scss'],
    standalone: true,
    changeDetection: ChangeDetectionStrategy.Eager,
    imports: [
        MatButtonModule,
        MatCheckboxModule,
        MatFormFieldModule,
        MatIcon,
        MatInputModule,
        MatSelectModule,
        MatTooltip,
        CdkCopyToClipboard,
        FormsModule,
        AsyncPipe,
    ],
})
export class LogViewerComponent implements OnChanges, OnDestroy {

    /** The application to follow. Changing it stops whatever was being followed. */
    @Input({required: true}) applicationId = '';

    /** The pool the page shows, so the picker has instances in it before Follow is pressed. */
    @Input() instances: LogInstance[] = [];

    @ViewChild('lines') linesBox?: ElementRef<HTMLDivElement>;

    following = false;
    /** The gateway has taken the watch, as opposed to the subscribe still being in flight. */
    acknowledged = false;
    /** Why the last watch was refused, until the next Follow. */
    failure = '';

    entries: ShownLine[] = [];
    /** What the acknowledgement listed, which is what is actually being followed. */
    targets: LogTarget[] = [];

    /** Empty follows every instance, which is what the gateway does with no `instanceId`. */
    instance = '';
    backlog = DEFAULT_LOG_LINES;
    filter = '';
    autoScroll = true;

    protected readonly backlogChoices = BACKLOG_CHOICES;
    protected readonly maxEntries = MAX_ENTRIES;
    protected readonly logStream = inject(LogStreamService);

    private watch: Subscription | undefined;
    /** Set while the view is being scrolled to the end, so that scroll is not read as the user's. */
    private scrolling = false;

    ngOnChanges(changes: SimpleChanges): void {
        // A different application is a different log: the lines of the last one are not this one's
        // backlog, and the watch is on an application ID the page has moved on from.
        if (changes['applicationId'] && !changes['applicationId'].firstChange) {
            this.stop();
            this.entries = [];
            this.targets = [];
            this.instance = '';
            this.failure = '';
        }
    }

    ngOnDestroy(): void {
        this.stop();
    }

    // -- following -----------------------------------------------------------------------------------

    /**
     * Starts following, from a backlog of the last {@link backlog} lines per instance.
     *
     * Also what a changed instance or backlog does, since both are part of what was subscribed: the
     * gateway reads them when the watch starts and the only way to change them is a new watch.
     */
    start(): void {
        this.watch?.unsubscribe();
        this.entries = [];
        this.targets = [];
        this.acknowledged = false;
        this.failure = '';
        this.following = true;
        this.watch = this.logStream.watch(this.applicationId, this.instance, this.backlog)
            .subscribe(event => this.onEvent(event));
    }

    /** Stops following and tells the gateway, leaving the lines already shown where they are. */
    stop(): void {
        this.watch?.unsubscribe();
        this.watch = undefined;
        this.following = false;
        this.acknowledged = false;
    }

    toggle(): void {
        if (this.following) {
            this.stop();
        } else {
            this.start();
        }
    }

    /** A setting that is part of the subscription: changed mid-flight, the watch is started again. */
    resubscribe(): void {
        if (this.following) {
            this.start();
        }
    }

    clear(): void {
        this.entries = [];
    }

    private onEvent(event: LogEvent): void {
        switch (event.kind) {
            case 'watching':
                // Also after a reconnect, when the watch was subscribed again and its backlog sent
                // again: the view starts over from it rather than showing those lines twice.
                this.targets = event.targets;
                this.entries = [];
                this.acknowledged = true;
                return;
            case 'lines': {
                const shown = event.entries.map(entry => ({
                    ...entry,
                    instanceId: event.instanceId,
                    host: event.host,
                }));
                const all = this.entries.concat(shown);
                this.entries = all.length > MAX_ENTRIES ? all.slice(all.length - MAX_ENTRIES) : all;
                if (this.autoScroll) {
                    // After the lines have been rendered, not with this frame's.
                    setTimeout(() => this.scrollToEnd());
                }
                return;
            }
            case 'failed':
                this.following = false;
                this.acknowledged = false;
                this.failure = event.message;
                this.watch = undefined;
                return;
        }
    }

    // -- what is shown -------------------------------------------------------------------------------

    /** The lines the filter leaves, which is every line when there is no filter. */
    get shownEntries(): ShownLine[] {
        const filter = this.filter.trim().toLowerCase();
        if (!filter) {
            return this.entries;
        }
        return this.entries.filter(entry => entry.message.toLowerCase().includes(filter));
    }

    /** Every line that is shown, as text, for the clipboard. */
    get shownText(): string {
        return this.shownEntries
            .map(entry => `${entry.timestamp} ${this.levelTag(entry.level)} ${this.shortInstance(entry.instanceId)} ${entry.message}`)
            .join('\n');
    }

    /**
     * The picker's instances: the pool the page knows, joined with what the gateway acknowledged.
     *
     * Both halves are needed. The page has the pool before anything is followed, so the picker is not
     * empty until Follow is pressed; the gateway has reachability, and any instance the pool has not
     * caught up with. Built on demand rather than stored, because both halves change underneath it.
     */
    get instanceChoices(): LogInstance[] {
        const byId = new Map<string, LogInstance>();
        for (const instance of this.instances) {
            if (instance.instanceId) {
                byId.set(instance.instanceId, {...instance, available: true});
            }
        }
        for (const target of this.targets) {
            const known = byId.get(target.instanceId);
            if (known) {
                known.available = target.available;
                known.host = known.host || target.host;
                continue;
            }
            byId.set(target.instanceId, {
                instanceId: target.instanceId,
                // An instance with no node is on the manager's own host - named rather than left
                // blank, so a list of them reads as "all here" instead of "nobody knows".
                host: target.host || (target.node ? '' : 'manager'),
                state: '',
                available: target.available,
            });
        }
        return [...byId.values()];
    }

    /** How many of the instances being followed cannot be reached, which is why they are silent. */
    get unreachable(): number {
        return this.targets.filter(target => !target.available).length;
    }

    /** How the watch stands, in the words the header shows beside the application's name. */
    get status(): string {
        if (this.failure) {
            return 'refused - ' + this.failure;
        }
        const state = this.logStream.state$.value;
        if (this.acknowledged && state === 'live') {
            const unreachable = this.unreachable;
            return `live · ${this.targets.length} instance(s)`
                + (unreachable > 0 ? ` · ${unreachable} not reachable (worker not connected)` : '');
        }
        if (state === 'live') {
            return 'subscribing...';
        }
        return state + (this.logStream.lastError ? ' - ' + this.logStream.lastError : '');
    }

    /** What the empty box says, which depends on why it is empty. */
    get emptyText(): string {
        if (!this.following) {
            return "Press Follow to see this application's output.";
        }
        if (this.filter.trim() && this.entries.length > 0) {
            return 'No line matches the filter.';
        }
        return this.acknowledged ? 'No output yet - waiting for lines.' : 'Connecting...';
    }

    /** One instance, as the picker names it: what it is, where it runs, and whether it answers. */
    instanceLabel(instance: LogInstance): string {
        return this.shortInstance(instance.instanceId)
            + (instance.host ? '  ·  ' + instance.host : '')
            + (instance.state && instance.state !== 'RUNNING' ? '  ·  ' + instance.state : '')
            + (instance.available ? '' : '  (not reachable)');
    }

    /**
     * What tells one instance from another.
     *
     * An instance ID is `<runtime name>-<uuid>`, so its first characters are the runtime name every
     * instance of the application shares and the first block of the uuid is the part that differs. An ID
     * of another shape is shown by its last twenty characters, for the same reason: the end of it is
     * where an ID that was built by appending something varies.
     */
    shortInstance(instanceId: string): string {
        if (!instanceId) {
            return '';
        }
        const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(instanceId);
        if (uuid) {
            return uuid[0].substring(0, 8);
        }
        return instanceId.length > 20 ? instanceId.substring(instanceId.length - 20) : instanceId;
    }

    /**
     * The level as a fixed-width tag, so the messages after it line up whatever the level is.
     *
     * The colour says it at a glance; the word says it in a line copied somewhere else, where the colour
     * does not survive.
     */
    levelTag(level: string): string {
        const lower = (level || '').toLowerCase();
        const word = lower === 'warning' ? 'WARN'
            : lower === 'critical' ? 'FATAL'
                : lower ? lower.toUpperCase() : '-';
        return (word + '     ').substring(0, 5);
    }

    /** The class that colours a line by its level - see the stylesheet. */
    levelClass(level: string): string {
        const lower = (level || '').toLowerCase();
        if (lower === 'error' || lower === 'fatal' || lower === 'critical') {
            return 'level-error';
        }
        if (lower === 'warning' || lower === 'warn') {
            return 'level-warning';
        }
        if (lower === 'debug' || lower === 'trace') {
            return 'level-quiet';
        }
        return '';
    }

    /**
     * A log line's own clock time, to the millisecond.
     *
     * Not {@link import("../date-utils.component.js").dateConversion}: these are lines of one burst and
     * the date on every one of them is today's, while the milliseconds are what orders two lines logged
     * in the same second. The date is in the tooltip for the one case it matters - a backlog that
     * reaches back past midnight.
     */
    lineTime(timestamp: string): string {
        if (!timestamp) {
            return '';
        }
        const at = new Date(timestamp);
        if (Number.isNaN(at.getTime())) {
            return timestamp;
        }
        const pad = (value: number, width = 2) => String(value).padStart(width, '0');
        return `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}.${pad(at.getMilliseconds(), 3)}`;
    }

    /** Whether to name the instance on each line: only when more than one is being followed. */
    get showInstance(): boolean {
        return this.instance === '' && this.targets.length > 1;
    }

    // -- scrolling -----------------------------------------------------------------------------------

    /**
     * Scrolling up stops the view chasing new lines; scrolled back to the bottom, it follows again.
     *
     * Which is also why {@link scrollToEnd} sets a flag: the scroll it performs raises this event too,
     * and a view that read its own scroll as the user's would never be able to stop following.
     */
    onScroll(): void {
        if (this.scrolling) {
            return;
        }
        const box = this.linesBox?.nativeElement;
        if (!box) {
            return;
        }
        // Within a line of the bottom counts as the bottom: a fractional scroll height is ordinary with
        // a zoomed page, and a box that has to be scrolled to the exact pixel never follows again.
        this.autoScroll = box.scrollHeight - box.scrollTop - box.clientHeight < 24;
    }

    private scrollToEnd(): void {
        const box = this.linesBox?.nativeElement;
        if (!box) {
            return;
        }
        this.scrolling = true;
        box.scrollTop = box.scrollHeight;
        setTimeout(() => (this.scrolling = false));
    }
}
