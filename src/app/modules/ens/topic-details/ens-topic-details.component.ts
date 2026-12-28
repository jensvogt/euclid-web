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
import {combineLatest, interval, map, Observable, Subscription as RxSubscription, throwError} from 'rxjs';
import type {EmailDelivery, Subscription, Topic} from 'euclid-ndk';

import {byteConversion} from '../../../shared/byte-utils.component';
import {dateConversion} from '../../../shared/date-utils.component';
import {FooterComponent} from '../../../shared/footer/footer.component';
import {autoReloadPeriod} from '../../../shared/list/euclid-list.component';
import {EuclidResourceComponent} from '../../../shared/resource/euclid-resource.component';
import {ResourceTag, ResourceTagsComponent} from '../../../shared/tags/resource-tags.component';
import {
    BUCKET,
    DEFAULT_EMAIL_LIMIT,
    DEFAULT_MAX_MESSAGE_LENGTH,
    EMAIL,
    SUBSCRIPTION_ACTIVE,
    SUBSCRIPTION_INACTIVE,
    EMAIL_FAILED,
    EnsService,
    INSTALLATION_RETENTION,
    QUEUE,
    RETENTION_FOREVER,
    retentionLabel,
    STOPPED,
    topicNameOf,
} from '../service/ens.service';
import {askToPublish} from '../publish/publish-message';
import {ensTopicDetailsActions, ensTopicDetailsSelectors} from './state/ens-topic-details.state';
import {textOf} from '../../../shared/resource-add/resource-add.component';

/**
 * What the subscribe dialog calls the two kinds of target.
 *
 * The page's words rather than the wire's `SQS` and `EMAIL`, which say which module answers rather than
 * what somebody is choosing between - and they are what {@link EnsTopicDetailsComponent.subscribe} maps
 * back from, so they are named rather than written twice.
 */
const QUEUE_CHOICE = 'a queue';
const BUCKET_CHOICE = 'an ESM bucket';
const EMAIL_CHOICE = 'an email address';

/** How many of a filter's attribute names a cell lists before it counts the rest. */
const FILTER_NAMES_SHOWN = 2;

/**
 * One topic: what it holds, what it is set to, and who is listening.
 *
 * The list has room for how much a topic holds and no more, so what it leaves out - the owner, the
 * length limit, its tags, and above all its subscriptions - is here, next to the actions that change
 * them. The subscriptions are the reason this page is worth more than the row it came from: a topic is
 * an instruction to deliver onward, and nothing else in this UI says where.
 */
@Component({
    selector: 'ens-topic-details',
    templateUrl: './ens-topic-details.component.html',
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
export class EnsTopicDetailsComponent extends EuclidResourceComponent implements OnInit, OnDestroy {

    topic$!: Observable<Topic | null>;
    subscriptions$!: Observable<Subscription[]>;
    /** What this topic's email subscriptions have not sent, or null when there is no tab for them. */
    emails$!: Observable<EmailDelivery[] | null>;
    error$!: Observable<string | null>;

    readonly subscriptionColumns = ['target', 'type', 'status', 'filter', 'created', 'actions'];
    readonly emailColumns = ['recipient', 'subject', 'status', 'attempts', 'next', 'created', 'actions'];

    /** How many emails were asked for, so the note can say what the table is at most. */
    protected readonly emailLimit = DEFAULT_EMAIL_LIMIT;

    /** The topic this page is about. Nothing here renames a topic, so this does not change. */
    ern = '';

    protected readonly byteConversion = byteConversion;
    protected readonly dateConversion = dateConversion;
    protected readonly stopped = STOPPED;
    protected readonly retention = retentionLabel;

    private readonly store = inject(Store);
    private readonly route = inject(ActivatedRoute);
    private readonly ensService = inject(EnsService);

    private updateSubscription: RxSubscription | undefined;

    /** The heading, from the moment the page opens rather than from the moment the server answers. */
    get topicName(): string {
        return topicNameOf(this.ern);
    }

    ngOnInit(): void {
        this.ern = this.route.snapshot.paramMap.get('topicErn') ?? '';
        this.topic$ = this.store.select(ensTopicDetailsSelectors.selectTopic);
        this.subscriptions$ = this.store.select(ensTopicDetailsSelectors.selectSubscriptions);
        this.emails$ = combineLatest([
            this.store.select(ensTopicDetailsSelectors.selectSubscriptions),
            this.store.select(ensTopicDetailsSelectors.selectEmails),
        ]).pipe(map(([subscriptions, emails]) => outboxToShow(subscriptions, emails)));
        this.error$ = this.store.select(ensTopicDetailsSelectors.selectError);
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
        this.store.dispatch(ensTopicDetailsActions.load({ern: this.ern}));
    }

    /**
     * What a subscription delivers to, in the words the page uses rather than the wire's.
     *
     * Anything else comes out as the server said it, rather than being translated into one of these two: a
     * row this page does not recognise is worth seeing as it is, and `SNS` - which this page used to offer
     * and ENS has never accepted - would read as a working subscription if it were dressed up as "topic".
     */
    targetKind(subscription: Subscription): string {
        switch (subscription.type) {
            case QUEUE:
                return 'queue';
            case BUCKET:
                return 'bucket';
            case EMAIL:
                return 'email';
            default:
                return subscription.type || '-';
        }
    }

    /**
     * Whether this subscription delivers at all.
     *
     * Anything that is not `INACTIVE` counts as delivering, which is the server's own reading: a row
     * written before the field existed carries no status, and is not a row in an unknown state.
     */
    isActive(subscription: Subscription): boolean {
        return subscription.status !== SUBSCRIPTION_INACTIVE;
    }

    /**
     * What a subscription's filter comes to, in a cell.
     *
     * The attribute names rather than the patterns: a regular expression is not something to read sideways
     * out of a table, while *which* attributes decide is the thing worth seeing at a glance. The patterns
     * are in the tooltip, and the dialog is where they are read properly.
     */
    filterText(subscription: Subscription): string {
        const names = Object.keys(subscription.filter ?? {});
        if (names.length === 0) {
            return 'everything';
        }
        return names.length <= FILTER_NAMES_SHOWN
            ? names.join(', ')
            : `${names.slice(0, FILTER_NAMES_SHOWN).join(', ')} +${names.length - FILTER_NAMES_SHOWN}`;
    }

    /** The filter in full, as the dialog would show it. */
    filterTooltip(subscription: Subscription): string {
        const filter = subscription.filter ?? {};
        const names = Object.keys(filter);
        if (names.length === 0) {
            return 'No filter: every message published here is delivered.';
        }
        // Joined with a semicolon rather than a newline: a Material tooltip wraps its text and does not
        // keep line breaks, so a newline here would run two conditions together into one sentence.
        return names.map((name: string) => `${name} matches ${filter[name]}`).join('; ');
    }

    /** The tags, counted for the tab's label - the component that shows them keeps its own rows. */
    tagCount(topic: Topic): number {
        return Object.keys(topic.tags ?? {}).length;
    }

    /**
     * What an email in the outbox is waiting for, as the row reads it.
     *
     * Only a pending email has a time to show: the server reports `nextAttemptAt` for that status alone. A
     * sending one has the field stored - the end of the claim the sending instance holds - and the server
     * does not report it, because when that email moves next is its claim lapsing rather than a time
     * anybody scheduled. A failed one is not tried again at all, so what it gets instead is `expireAt`,
     * which is when it stops being kept - said here so the column is not blank on the one kind of row
     * somebody opened this tab to look at.
     */
    emailWaitFor(email: EmailDelivery): string {
        if (email.status === EMAIL_FAILED) {
            return email.expireAt ? 'kept until ' + dateConversion(email.expireAt) : 'not tried again';
        }
        return email.nextAttemptAt ? dateConversion(email.nextAttemptAt) : '-';
    }

    /** Whether this row is one that did not go out, which is what the table marks rather than colours. */
    emailFailed(email: EmailDelivery): boolean {
        return email.status === EMAIL_FAILED;
    }

    // -- the topic itself ----------------------------------------------------------------------------

    /** Stops delivery, or starts it and releases whatever was held in the meantime. */
    toggleTopic(topic: Topic): void {
        const stopped = topic.status === STOPPED;
        this.run(
            stopped ? this.ensService.startTopic(topic.ern) : this.ensService.stopTopic(topic.ern),
            stopped ? 'Topic started, held messages released' : 'Topic stopped, messages will be held',
        );
    }

    publishMessage(topic: Topic): void {
        askToPublish(
            this.dialog,
            topic.name,
            topic.maxMessageLength || DEFAULT_MAX_MESSAGE_LENGTH,
            request => this.run(
                this.ensService.publishMessage(topic.ern, request.body, request.attributes),
                'Message published',
            ),
        );
    }

    /** How long published messages are kept. The two special values are worth spelling out in the hint. */
    setRetention(topic: Topic): void {
        this.addThen(
            'Retention for ' + topic.name,
            [{
                name: 'retentionPeriod',
                label: 'Retention (s)',
                type: 'number',
                required: true,
                value: topic.retentionPeriod,
                hint: `${INSTALLATION_RETENTION} follows the installation's setting, ${RETENTION_FOREVER} keeps messages indefinitely.`,
            }],
            values => this.ensService.setTopicRetention(topic.ern, Number(values['retentionPeriod'])),
            'Retention changed',
            'Save',
        );
    }

    setMaxMessageLength(topic: Topic): void {
        this.addThen(
            'Maximum message length for ' + topic.name,
            [{
                name: 'maxMessageLength',
                label: 'Bytes',
                type: 'number',
                required: true,
                value: topic.maxMessageLength,
                hint: 'Has to be a positive number of bytes.',
            }],
            values => this.ensService.setTopicMaxMessageLength(topic.ern, Number(values['maxMessageLength'])),
            'Maximum message length changed',
            'Save',
        );
    }

    /**
     * Fans everything the topic still holds out again.
     *
     * Behind a confirmation because it is not a repair: a subscriber that received a message the first
     * time receives it a second time, which is what makes this useful for a subscription added after the
     * fact and disruptive for one that was there all along.
     */
    resendMessages(topic: Topic): void {
        this.confirmThen(
            {
                title: 'Resend messages',
                message: `Deliver the ${topic.messages} messages ${topic.name} holds to every subscriber again? Subscribers that already received them receive them a second time.`,
                confirm: 'Resend',
            },
            this.ensService.resendMessages(topic.ern),
            'Resend started',
        );
    }

    purgeTopic(topic: Topic): void {
        this.confirmThen(
            {
                title: 'Purge topic',
                message: `Delete the ${topic.messages} messages ${topic.name} is holding? This cannot be undone.`,
                confirm: 'Purge',
            },
            this.ensService.purgeTopic(topic.ern),
            'Topic purged',
        );
    }

    /**
     * Deletes the topic and leaves for the list.
     *
     * Reloading afterwards is what every other action here does and the one thing this one must not do:
     * the topic this page is about is gone, so reading it back would answer with an error rather than a
     * refresh.
     */
    deleteTopic(topic: Topic): void {
        this.confirmThen(
            {
                title: 'Delete topic',
                message: `Delete ${topic.name} and its subscriptions? This cannot be undone.`,
            },
            this.ensService.deleteTopic(topic.ern),
            'Topic deleted',
            () => void this.router.navigate(['/ens-topic-list']),
        );
    }

    // -- subscriptions -------------------------------------------------------------------------------

    /**
     * Sends what arrives at this topic onward to a queue, into a bucket, or out as an email.
     *
     * One field for the target, because the server has one: `targetErn` carries a queue, a bucket or an
     * address, and which it is read as is what the kind above it says. A queue or a bucket may be given by
     * name - the gateway resolves it against the kind - or by ERN, which is what reaches another
     * namespace; an address is nothing euclid resolves at all.
     *
     * Nothing here is second-guessed before it is sent. A bucket needs `esm:put-object` on it, email
     * needs the installation to have it switched on and the domain to be one it allows, and whether either
     * holds is not something the browser knows - each comes back as the server's own sentence, naming the
     * permission or the setting to look at.
     */
    subscribe(topic: Topic): void {
        this.addThen(
            'Subscribe to ' + topic.name,
            [
                {
                    name: 'type',
                    label: 'Deliver to',
                    type: 'select',
                    options: [QUEUE_CHOICE, BUCKET_CHOICE, EMAIL_CHOICE],
                    value: QUEUE_CHOICE,
                },
                {
                    name: 'targetErn',
                    label: 'Target',
                    required: true,
                    hint: 'The queue, the bucket or the address, as the kind above says. A queue or a bucket'
                        + ' can be named rather than spelled out as an ERN, and is then looked for in this'
                        + ' namespace; an ERN is what reaches another one.',
                },
                {
                    name: 'about-targets',
                    label: 'A bucket stores every message as an object under'
                        + ' <topic>/<year>/<month>/<day>/<messageId>, ending .json, .xml or .txt by the'
                        + " message's content type, with the message's attributes on it - and needs"
                        + ' esm:put-object on that bucket. An email sends every message as plain text, with'
                        + " the message's subject attribute as its subject or this topic's name when it has"
                        + ' none; what the mail server would not take waits in the Emails tab.',
                    type: 'note',
                },
            ],
            values => this.ensService.subscribe(
                topic.ern,
                textOf(values['targetErn']),
                subscriptionTypeOf(textOf(values['type'])),
            ),
            'Subscribed',
            'Subscribe',
        );
    }

    unsubscribe(topic: Topic, subscription: Subscription): void {
        this.confirmThen(
            {
                title: 'Unsubscribe',
                message: `Stop delivering ${topic.name} to ${subscription.targetErn}? What has already been delivered stays where it is.`,
                confirm: 'Unsubscribe',
            },
            this.ensService.unsubscribe(subscription.ern),
            'Unsubscribed',
        );
    }

    /**
     * Switches delivery to one target off, or back on.
     *
     * Behind a confirmation in the off direction and not in the on one, because only one of them loses
     * anything: a message published while a subscription is off is not handed over when it comes back on.
     * The topic keeps it for its retention period and "Resend messages" is what hands it over afterwards -
     * to every subscriber at once, which is why that is a separate decision rather than part of this one.
     */
    toggleSubscription(topic: Topic, subscription: Subscription): void {
        if (!this.isActive(subscription)) {
            this.run(
                this.ensService.setSubscriptionStatus(subscription.ern, SUBSCRIPTION_ACTIVE),
                'Delivering again',
            );
            return;
        }
        this.confirmThen(
            {
                title: 'Stop delivering',
                message: `Stop delivering ${topic.name} to ${subscription.targetErn}? Messages published while it`
                    + ' is off are not handed over when it is switched back on - the topic keeps them for its'
                    + ' retention period, and only a resend delivers them, to every subscriber.',
                confirm: 'Stop',
            },
            this.ensService.setSubscriptionStatus(subscription.ern, SUBSCRIPTION_INACTIVE),
            'Delivery stopped',
        );
    }

    /**
     * Replaces one subscription's filter, which is the only way the server changes one.
     *
     * Asked for as JSON because that is what it is - an object of attribute name to regular expression, the
     * same text `euclid-cli ens subscribe --filter` takes - and because the alternative, a line of
     * `name=pattern` pairs, cannot be parsed back: `a{1,3}` is a perfectly ordinary pattern with a comma in
     * it. The current filter is shown the same way, so what the dialog opens with is what it would send.
     *
     * What is typed is parsed rather than passed on: a filter that is not an object of strings is refused
     * here, and so is one that will not parse at all. That last one matters more than it looks - the server
     * reads a missing filter as an empty one and removes the filter, so sending `{}` for text somebody
     * mistyped would quietly open the subscription to everything.
     */
    setFilter(topic: Topic, subscription: Subscription): void {
        this.addThen(
            'Filter ' + topic.name + ' to ' + subscription.targetErn,
            [
                {
                    name: 'filter',
                    label: 'Filter',
                    required: true,
                    value: JSON.stringify(subscription.filter ?? {}),
                    hint: 'A JSON object of attribute name to regular expression. {} delivers everything.',
                },
                {
                    name: 'about-filter',
                    label: "Every named attribute has to be on the message and its whole value has to match -"
                        + ' a message without one of them is not delivered, and neither is one whose value only'
                        + ' contains the pattern. At most 20 attributes, patterns up to a kilobyte, and the'
                        + " server's regular expressions are Boost's rather than JavaScript's.",
                    type: 'note',
                },
            ],
            values => {
                const filter = filterFrom(textOf(values['filter']));
                return typeof filter === 'string'
                    ? throwError(() => new Error(filter))
                    : this.ensService.setSubscriptionFilter(subscription.ern, filter);
            },
            'Filter set',
            'Save',
        );
    }

    // -- tags ----------------------------------------------------------------------------------------

    /**
     * Adds a tag.
     *
     * `add-topic-tag` rather than `set-topic-tag`: adding is what this is, and a key the topic already
     * carries keeps the value it has rather than quietly losing it to whatever was typed here.
     * {@link editTag} is how a value is meant to change.
     */
    addTag(topic: Topic): void {
        this.addThen(
            'Add a tag to ' + topic.name,
            [
                {name: 'key', label: 'Key', required: true},
                {name: 'value', label: 'Value'},
            ],
            values => this.ensService.addTopicTag(topic.ern, textOf(values['key']), textOf(values['value'])),
            'Tag added',
            'Add',
        );
    }

    /** Only the value is asked for: changing the key would leave the old tag behind rather than rename it. */
    editTag(topic: Topic, tag: ResourceTag): void {
        this.addThen(
            'Edit ' + tag.key,
            [{name: 'value', label: 'Value', value: tag.value, hint: 'Currently ' + (tag.value || 'empty')}],
            values => this.ensService.setTopicTag(topic.ern, tag.key, textOf(values['value'])),
            'Tag changed',
            'Save',
        );
    }

    deleteTag(topic: Topic, tag: ResourceTag): void {
        this.confirmThen(
            {title: 'Delete tag', message: `Remove the tag ${tag.key} from ${topic.name}?`},
            this.ensService.deleteTopicTag(topic.ern, tag.key),
            'Tag deleted',
        );
    }
}

/**
 * A typed filter from what was in the box, or the sentence saying why there is none.
 *
 * A string for the failure rather than a thrown error or a null, because the caller has to tell the two
 * apart and the reason is what reaches the snackbar: "not valid JSON" and "a pattern must be a string" are
 * different mistakes and the second is the one somebody makes by nesting an object.
 *
 * An array, a number and a null are all refused along with anything whose values are not strings: the
 * server takes a map of strings, and `JSON.parse` is happy with much more than that.
 */
function filterFrom(text: string): Record<string, string> | string {
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        return 'The filter is not valid JSON. An empty filter is {} - the braces are part of it.';
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return 'The filter must be a JSON object of attribute name to regular expression.';
    }
    const filter: Record<string, string> = {};
    for (const [name, pattern] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof pattern !== 'string') {
            return `The pattern for ${name} must be a string.`;
        }
        filter[name] = pattern;
    }
    return filter;
}

/**
 * The wire's name for the kind that was chosen.
 *
 * A function rather than three ternaries in the call: the choices are the page's words and the types are
 * the server's, and one place to read the mapping is one place to change it when a fourth kind arrives.
 */
function subscriptionTypeOf(choice: string): string {
    switch (choice) {
        case BUCKET_CHOICE:
            return BUCKET;
        case EMAIL_CHOICE:
            return EMAIL;
        default:
            return QUEUE;
    }
}

/**
 * The outbox when it is worth a tab, and null when it is not.
 *
 * Shown for a topic that has an email subscription, which is the thing the tab is about, and also for one
 * whose outbox is not empty without having one: unsubscribing does not clear what an EMAIL subscription
 * left behind, so a failed email outlives the subscription that made it, and that is exactly the row
 * somebody is looking for when they unsubscribed to stop the noise.
 *
 * Null for the ordinary topic that delivers to queues, where the answer is always an empty list and a tab
 * saying so is a tab about nothing.
 *
 * The emails are passed through as they came, newest first, which is the order the server reads them out
 * of the collection in.
 */
function outboxToShow(subscriptions: Subscription[], emails: EmailDelivery[]): EmailDelivery[] | null {
    const mails = subscriptions.some((subscription: Subscription) => subscription.type === EMAIL);
    return mails || emails.length > 0 ? emails : null;
}
