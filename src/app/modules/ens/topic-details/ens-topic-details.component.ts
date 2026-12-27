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
import {combineLatest, interval, map, Observable, Subscription as RxSubscription} from 'rxjs';
import type {Subscription, Topic} from 'euclid-ndk';

import {byteConversion} from '../../../shared/byte-utils.component';
import {dateConversion} from '../../../shared/date-utils.component';
import {FooterComponent} from '../../../shared/footer/footer.component';
import {autoReloadPeriod} from '../../../shared/list/euclid-list.component';
import {EuclidResourceComponent} from '../../../shared/resource/euclid-resource.component';
import {ResourceTag, ResourceTagsComponent} from '../../../shared/tags/resource-tags.component';
import {
    DEFAULT_EMAIL_LIMIT,
    EMAIL,
    EMAIL_FAILED,
    EnsService,
    INSTALLATION_RETENTION,
    QUEUE,
    RETENTION_FOREVER,
    retentionLabel,
    STOPPED,
    topicNameOf,
    TopicEmail,
} from '../service/ens.service';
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
const EMAIL_CHOICE = 'an email address';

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
    emails$!: Observable<TopicEmail[] | null>;
    error$!: Observable<string | null>;

    readonly subscriptionColumns = ['target', 'type', 'created', 'actions'];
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
            case EMAIL:
                return 'email';
            default:
                return subscription.type || '-';
        }
    }

    /** The tags, counted for the tab's label - the component that shows them keeps its own rows. */
    tagCount(topic: Topic): number {
        return Object.keys(topic.tags ?? {}).length;
    }

    /**
     * What an email in the outbox is waiting for, as the row reads it.
     *
     * A failed one has nothing to wait for: `nextAttemptAt` is the end of a claim or the time of the next
     * try, and an email that was refused for good or ran out of attempts gets neither. What it has instead
     * is `expireAt`, which is when it stops being kept - said here so the column is not blank on the one
     * kind of row somebody opened this tab to look at.
     */
    emailWaitFor(email: TopicEmail): string {
        if (email.status === EMAIL_FAILED) {
            return email.expireAt ? 'kept until ' + dateConversion(email.expireAt) : 'not tried again';
        }
        return email.nextAttemptAt ? dateConversion(email.nextAttemptAt) : '-';
    }

    /** Whether this row is one that did not go out, which is what the table marks rather than colours. */
    emailFailed(email: TopicEmail): boolean {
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
        this.addThen(
            'Publish to ' + topic.name,
            [{name: 'body', label: 'Body', required: true}],
            values => this.ensService.publishMessage(topic.ern, textOf(values['body'])),
            'Message published',
            'Publish',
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
     * Sends what arrives at this topic onward to a queue, or out as an email.
     *
     * One field for the target, because the server has one: `targetErn` carries a queue's ERN for a queue
     * and a plain address for an email, and which of the two it is read as is what the kind above it says.
     * A queue is named by ERN rather than by name - a subscription can point into another namespace, and a
     * name would be resolved in this one - while an address is nothing euclid resolves at all.
     *
     * Email is refused unless the installation has it switched on, and for a domain its allow-list leaves
     * out. Both come back as the server's own sentence, naming the setting to look at, so neither is
     * second-guessed here: whether this installation sends email is not something the browser knows.
     */
    subscribe(topic: Topic): void {
        this.addThen(
            'Subscribe to ' + topic.name,
            [
                {
                    name: 'type',
                    label: 'Deliver to',
                    type: 'select',
                    options: [QUEUE_CHOICE, EMAIL_CHOICE],
                    value: QUEUE_CHOICE,
                },
                {
                    name: 'targetErn',
                    label: 'Target',
                    required: true,
                    hint: 'The ERN of the queue to deliver to, or the address to mail - whichever the kind'
                        + ' above says. An address needs email enabled on this installation, and a domain it'
                        + ' allows.',
                },
                {
                    name: 'about-email',
                    label: 'An email subscription sends every message published here as plain text, with the'
                        + " message's subject attribute as its subject or this topic's name when it has none."
                        + ' What the mail server would not take waits in the topic\'s outbox -'
                        + ' euclid-cli ens list-emails.',
                    type: 'note',
                },
            ],
            values => this.ensService.subscribe(
                topic.ern,
                textOf(values['targetErn']),
                textOf(values['type']) === EMAIL_CHOICE ? EMAIL : QUEUE,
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
function outboxToShow(subscriptions: Subscription[], emails: TopicEmail[]): TopicEmail[] | null {
    const mails = subscriptions.some((subscription: Subscription) => subscription.type === EMAIL);
    return mails || emails.length > 0 ? emails : null;
}
