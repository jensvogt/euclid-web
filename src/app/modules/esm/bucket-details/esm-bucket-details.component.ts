import {Component, OnDestroy, OnInit, inject, ChangeDetectionStrategy} from '@angular/core';
import {AsyncPipe} from '@angular/common';
import {ActivatedRoute, RouterLink} from '@angular/router';
import {CdkCopyToClipboard} from '@angular/cdk/clipboard';
import {MatIconButton} from '@angular/material/button';
import {MatCard, MatCardContent, MatCardHeader} from '@angular/material/card';
import {MatDivider} from '@angular/material/divider';
import {MatIcon} from '@angular/material/icon';
import {MatMenuModule} from '@angular/material/menu';
import {MatTableModule} from '@angular/material/table';
import {MatTabsModule} from '@angular/material/tabs';
import {MatTooltip} from '@angular/material/tooltip';
import {Store} from '@ngrx/store';
import {interval, Observable, Subscription, tap} from 'rxjs';
import type {Bucket, RenameBucketResult} from 'euclid-ndk';

import {byteConversion} from '../../../shared/byte-utils.component';
import {dateConversion} from '../../../shared/date-utils.component';
import {FooterComponent} from '../../../shared/footer/footer.component';
import {autoReloadPeriod} from '../../../shared/list/euclid-list.component';
import {EuclidResourceComponent} from '../../../shared/resource/euclid-resource.component';
import {ResourceTag, ResourceTagsComponent} from '../../../shared/tags/resource-tags.component';
import {
    bucketNameOf,
    EsmService,
    LifecycleRule,
    MAX_LIFECYCLE_DAYS,
    MIN_LIFECYCLE_DAYS,
} from '../service/esm.service';
import {esmBucketDetailsActions, esmBucketDetailsSelectors} from './state/esm-bucket-details.state';
import {textOf} from '../../../shared/resource-add/resource-add.component';

/**
 * One bucket: everything it records, and everything that can be changed about it.
 *
 * The list has room for what tells two buckets apart and no more, so what it leaves out - the owner, the
 * key a bucket encrypts under, its tags - is here, next to the actions that change them. The bucket menu
 * in the list stays as it is: it is the right place to do one thing to one of forty rows, and this is the
 * right place to look at one bucket and work on it.
 */
@Component({
    selector: 'esm-bucket-details',
    templateUrl: './esm-bucket-details.component.html',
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
        MatTabsModule,
        ResourceTagsComponent,
        CdkCopyToClipboard,
        RouterLink,
        AsyncPipe,
        FooterComponent,
    ],
})
export class EsmBucketDetailsComponent extends EuclidResourceComponent implements OnInit, OnDestroy {

    bucket$!: Observable<Bucket | null>;
    error$!: Observable<string | null>;

    /** The bucket this page is about. Not `readonly`: a rename gives the bucket a new one. */
    ern = '';

    /**
     * The bucket's lifecycle rules, read beside the bucket rather than with it.
     *
     * `get-bucket-lifecycle` is its own action: a bucket listing says nothing about rules, so the page
     * asks for them itself. Held as an array rather than built per change-detection pass, because
     * `mat-table` takes its rows by reference.
     */
    rules: LifecycleRule[] = [];
    readonly ruleColumns = ['id', 'prefix', 'archiveAfterDays', 'restoreDays', 'enabled', 'actions'];

    /** How many tags the bucket carries, for the tab that holds them: the table itself is the shared component's. */
    tagCount(bucket: Bucket): number {
        return Object.keys(bucket.tags ?? {}).length;
    }

    protected readonly byteConversion = byteConversion;
    protected readonly dateConversion = dateConversion;

    private readonly store = inject(Store);
    private readonly route = inject(ActivatedRoute);
    private readonly esmService = inject(EsmService);

    private updateSubscription: Subscription | undefined;

    /** The heading, from the moment the page opens rather than from the moment the server answers. */
    get bucketName(): string {
        return bucketNameOf(this.ern);
    }

    ngOnInit(): void {
        this.ern = this.route.snapshot.paramMap.get('bucketErn') ?? '';
        this.bucket$ = this.store.select(esmBucketDetailsSelectors.selectBucket);
        this.error$ = this.store.select(esmBucketDetailsSelectors.selectError);
        this.load();
        this.updateSubscription = interval(autoReloadPeriod()).subscribe(() => this.load());
    }

    ngOnDestroy(): void {
        this.updateSubscription?.unsubscribe();
    }

    override load(): void {
        if (!this.ern) {
            return;
        }
        this.lastUpdate = new Date();
        this.store.dispatch(esmBucketDetailsActions.load({ern: this.ern}));
        this.loadLifecycle();
    }

    /**
     * Reads the rules.
     *
     * Quietly on a failure rather than into the snackbar: this runs on every reload, and a bucket whose
     * rules cannot be read is a bucket whose other half of the page is still worth showing.
     */
    private loadLifecycle(): void {
        this.esmService.getBucketLifecycle(this.ern).subscribe({
            next: (rules: LifecycleRule[]) => this.rules = [...rules].sort((left, right) => left.id.localeCompare(right.id)),
            error: () => this.rules = [],
        });
    }

    // -- the bucket itself ---------------------------------------------------------------------------

    /**
     * Renames the bucket, and follows it.
     *
     * A rename gives the bucket a new ERN and nothing answers to the old one afterwards, so this page
     * has to move to the new address before it reads the bucket back - otherwise the reload that follows
     * every action would ask for a bucket that no longer exists. The old URL is replaced rather than
     * pushed, because going back to it would land on that same missing bucket.
     */
    renameBucket(bucket: Bucket): void {
        this.addThen(
            'Rename ' + bucket.name,
            [{name: 'newName', label: 'New name', required: true, value: bucket.name}],
            values => this.esmService.renameBucket(bucket.ern, textOf(values['newName'])).pipe(
                tap((result: RenameBucketResult) => {
                    this.ern = result.ern;
                    void this.router.navigate(['/esm-bucket-list', 'bucket', result.ern], {replaceUrl: true});
                }),
            ),
            'Bucket renamed',
            'Rename',
        );
    }

    /**
     * Encrypts the bucket.
     *
     * An empty key ID is the usual answer: ESM mints a key for the bucket, and the point is that the
     * objects are encrypted rather than which key it was.
     */
    enableEncryption(bucket: Bucket): void {
        this.addThen(
            'Encrypt ' + bucket.name,
            [{
                name: 'keyId',
                label: 'Key ID',
                hint: 'Leave empty and ESM creates a key for this bucket.',
            }],
            values => this.esmService.enableEncryption(bucket.ern, textOf(values['keyId'])),
            'Encryption enabled',
            'Encrypt',
        );
    }

    disableEncryption(bucket: Bucket): void {
        this.confirmThen(
            {
                title: 'Disable encryption',
                message: `Stop encrypting new objects in ${bucket.name}? Objects already encrypted stay encrypted and readable.`,
                confirm: 'Disable',
            },
            this.esmService.disableEncryption(bucket.ern),
            'Encryption disabled',
        );
    }

    /** Marks the bucket as euclid's own plumbing, or stops doing so. Reversible, which is why it is a toggle. */
    toggleInternal(bucket: Bucket): void {
        this.confirmThen(
            {
                title: bucket.internal ? 'Make visible' : 'Mark as internal',
                message: bucket.internal
                    ? `Show ${bucket.name} in ordinary bucket listings again?`
                    : `Mark ${bucket.name} as one of euclid's own buckets? It is left out of ordinary listings.`,
                confirm: bucket.internal ? 'Make visible' : 'Mark',
            },
            this.esmService.setBucketInternal(bucket.ern, !bucket.internal),
            bucket.internal ? 'Bucket is visible' : 'Bucket marked as internal',
        );
    }

    /**
     * Keeps what an upload replaces, or stops keeping it.
     *
     * Worth confirming in both directions, because each has a consequence that is not in the name.
     * Turning it on changes what an upload of bytes the key already holds does: nothing is written and
     * no event is published, which a subscriber waiting on one would notice. Turning it off keeps every
     * version already made - it only stops new ones, and those versions go on taking up the disk until
     * something deletes them one at a time.
     */
    toggleVersioning(bucket: Bucket): void {
        this.confirmThen(
            {
                title: bucket.versioning ? 'Stop keeping versions' : 'Keep versions',
                message: bucket.versioning
                    ? `Stop keeping replaced objects in ${bucket.name}? The versions already kept stay where`
                        + ' they are - only a delete of one removes it - and an upload over a key overwrites again.'
                    : `Keep the object an upload replaces in ${bucket.name}? An upload of bytes a key already`
                        + ' holds is then ignored: nothing is written and no event is published.',
                confirm: bucket.versioning ? 'Stop' : 'Keep',
            },
            this.esmService.setBucketVersioning(bucket.ern, {enabled: !bucket.versioning}),
            bucket.versioning ? 'Versions are no longer kept' : 'Versions are kept',
        );
    }

    /**
     * Caps how many versions a key keeps.
     *
     * Set on its own rather than alongside the switch above, because the server treats the two as
     * separate changes and so should the page: somebody lowering a limit has not asked to turn
     * versioning off, and somebody turning versioning on has not asked for a limit.
     *
     * No confirmation, unlike the switch: nothing is deleted by setting this. The oldest beyond the limit
     * go when an upload next makes a version *of that key*, so a bucket nobody writes to keeps what it
     * already has, and a key that is written to prunes itself at that moment.
     */
    setMaxVersions(bucket: Bucket): void {
        this.addThen(
            'Versions kept per key in ' + bucket.name,
            [{
                name: 'maxVersions',
                label: 'Versions kept',
                type: 'number',
                required: true,
                value: bucket.maxVersions,
                hint: '0 keeps every version. Any other number is how many a key keeps besides its current'
                    + ' object, so 3 keeps the object and the three before it. Applied when an upload makes'
                    + ' a new version, not to the bucket as it stands.',
            }],
            values => this.esmService.setBucketVersioning(bucket.ern, {
                maxVersions: Number(values['maxVersions']),
            }),
            'Version limit set',
            'Set',
        );
    }

    /**
     * How many versions a key keeps, as the property reads it.
     *
     * "every version" rather than "0", which is the number the server stores and reads as the opposite of
     * what it is: zero is no limit, not "keep none". Said for a bucket with versioning off too, where
     * nothing is being kept at all - the limit is still what will apply the moment it goes on, and the row
     * above already says which way that switch is set.
     */
    versionsKeptText(bucket: Bucket): string {
        return bucket.maxVersions === 0 ? 'every version' : `${bucket.maxVersions} besides the current one`;
    }

    purgeBucket(bucket: Bucket): void {
        this.confirmThen(
            {
                title: 'Purge bucket',
                message: `Delete all ${bucket.objects} objects in ${bucket.name} and keep the bucket? This cannot be undone.`,
                confirm: 'Purge',
            },
            this.esmService.purgeBucket(bucket.ern),
            'Bucket purged',
        );
    }

    /**
     * Deletes the bucket and leaves for the list.
     *
     * Reloading afterwards is what every other action here does and the one thing this one must not do:
     * the bucket this page is about is gone, so reading it back would answer with an error rather than a
     * refresh.
     *
     * The objects go with it - the server stopped refusing a bucket that has them - so the message counts
     * them rather than offering to purge first, which is now a way of doing half of this.
     */
    deleteBucket(bucket: Bucket): void {
        this.confirmThen(
            {
                title: 'Delete bucket',
                message: bucket.objects > 0
                    ? `Delete ${bucket.name} and the ${bucket.objects} objects in it? This cannot be undone, and the bucket stays listed until the server has worked through them.`
                    : `Delete ${bucket.name}? This cannot be undone.`,
            },
            this.esmService.deleteBucket(bucket.ern, bucket.objects > 0),
            'Bucket deleted',
            () => void this.router.navigate(['/esm-bucket-list']),
        );
    }

    // -- tags ----------------------------------------------------------------------------------------

    /**
     * Adds a tag.
     *
     * `add-bucket-tag` rather than `set-bucket-tag`: adding is what this is, and a key the bucket already
     * carries keeps the value it has rather than quietly losing it to whatever was typed here. The reload
     * that follows shows which of the two happened - {@link editTag} is how a value is meant to change.
     */
    addTag(bucket: Bucket): void {
        this.addThen(
            'Add a tag to ' + bucket.name,
            [
                {name: 'key', label: 'Key', required: true},
                {name: 'value', label: 'Value'},
            ],
            values => this.esmService.addBucketTag(bucket.ern, textOf(values['key']), textOf(values['value'])),
            'Tag added',
            'Add',
        );
    }

    /**
     * Changes a tag's value.
     *
     * Only the value is asked for: changing the key would leave the old tag behind rather than rename it,
     * so the dialog names the key in its title and offers what it is set to now. `set-bucket-tag` rather
     * than `add-bucket-tag`, because overwriting is the whole point of this one.
     */
    editTag(bucket: Bucket, tag: ResourceTag): void {
        this.addThen(
            'Edit ' + tag.key,
            [{name: 'value', label: 'Value', value: tag.value, hint: 'Currently ' + (tag.value || 'empty')}],
            values => this.esmService.setBucketTag(bucket.ern, tag.key, textOf(values['value'])),
            'Tag changed',
            'Save',
        );
    }

    deleteTag(bucket: Bucket, tag: ResourceTag): void {
        this.confirmThen(
            {title: 'Delete tag', message: `Remove the tag ${tag.key} from ${bucket.name}?`},
            this.esmService.deleteBucketTag(bucket.ern, tag.key),
            'Tag deleted',
        );
    }

    // -- lifecycle -----------------------------------------------------------------------------------

    /**
     * Adds a rule, or changes the one named in the dialog's title.
     *
     * One method for both because the call is the same: `set-bucket-lifecycle` takes the whole set, so
     * adding and editing are each the current rules with one of them replaced. The ID is what a rule is
     * known by within its bucket, so editing one does not offer it - changing it there would leave the
     * old rule behind and add a second.
     */
    setRule(bucket: Bucket, rule?: LifecycleRule): void {
        const days = `From ${MIN_LIFECYCLE_DAYS} to ${MAX_LIFECYCLE_DAYS} days.`;
        this.addThen(
            rule ? `Rule ${rule.id}` : 'Add a lifecycle rule to ' + bucket.name,
            [
                ...(rule ? [] : [{name: 'id', label: 'Rule ID', required: true, hint: 'What the rule is known by in this bucket.'}]),
                {
                    name: 'prefix',
                    label: 'Key prefix',
                    value: rule?.prefix ?? '',
                    hint: 'The keys this covers. Empty is the whole bucket, and the longest matching prefix wins.',
                },
                {
                    name: 'archiveAfterDays',
                    label: 'Archive after (days)',
                    type: 'number',
                    required: true,
                    value: rule?.archiveAfterDays ?? 30,
                    hint: `Days an object may go unused - unread, or unchanged if never read - before it is archived. ${days}`,
                },
                {
                    name: 'restoreDays',
                    label: 'Restore grace (days)',
                    type: 'number',
                    required: true,
                    value: rule?.restoreDays ?? 7,
                    hint: `How long a restored object stays online before this applies to it again. ${days}`,
                },
                {name: 'enabled', label: 'Enabled', type: 'boolean', value: rule?.enabled ?? true},
            ],
            values => {
                const changed: LifecycleRule = {
                    id: rule ? rule.id : textOf(values['id']).trim(),
                    prefix: textOf(values['prefix'] ?? ''),
                    archiveAfterDays: Number(values['archiveAfterDays']),
                    restoreDays: Number(values['restoreDays']),
                    enabled: values['enabled'] === true,
                };
                const rest = this.rules.filter(other => other.id !== changed.id);
                return this.esmService.setBucketLifecycle(bucket.ern, [...rest, changed]);
            },
            rule ? 'Rule saved' : 'Rule added',
            rule ? 'Save' : 'Add',
        );
    }

    /** Switches one rule off, or back on, without asking anything else about it. */
    toggleRule(bucket: Bucket, rule: LifecycleRule): void {
        this.run(
            this.esmService.setBucketLifecycle(
                bucket.ern,
                this.rules.map(other => other.id === rule.id ? {...other, enabled: !other.enabled} : other),
            ),
            rule.enabled ? `${rule.id} switched off` : `${rule.id} switched on`,
        );
    }

    /**
     * Removes one rule, by sending the others.
     *
     * Worth confirming though nothing is deleted by it: what the rule was doing was archiving objects,
     * and whoever is looking at this table may be about to stop that happening.
     */
    deleteRule(bucket: Bucket, rule: LifecycleRule): void {
        this.confirmThen(
            {
                title: 'Delete lifecycle rule',
                message: `Remove ${rule.id} from ${bucket.name}? Objects it has already archived stay archived`
                    + ' - a rule decides what to archive, not what to bring back.',
            },
            this.esmService.setBucketLifecycle(bucket.ern, this.rules.filter(other => other.id !== rule.id)),
            'Rule deleted',
        );
    }

    /** Removes every rule at once, which is what `delete-bucket-lifecycle` is for. */
    clearLifecycle(bucket: Bucket): void {
        this.confirmThen(
            {
                title: 'Delete every lifecycle rule',
                message: `Remove all ${this.rules.length} rules from ${bucket.name}? Nothing new will be archived.`
                    + ' What is already archived stays archived.',
                confirm: 'Remove all',
            },
            this.esmService.deleteBucketLifecycle(bucket.ern),
            'Lifecycle rules deleted',
        );
    }
}
