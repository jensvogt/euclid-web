import {Injectable} from '@angular/core';
import {map, Observable} from 'rxjs';
import type {Subscription, Topic, TopicMessage} from 'euclid-ndk';

import {EuclidHttpService, ListQuery, listPayload, PageQuery, pagePayload, Page} from '../../../services/euclid-http.service';
import {EuclidSessionService} from '../../../services/euclid-session.service';

export const TARGET = 'ens';

export const DEFAULT_MAX_MESSAGE_LENGTH = 1024 * 1024;

/**
 * What a subscription delivers to, and what {@link EnsService.subscribe} names the two kinds by.
 *
 * `SQS` and `EMAIL` are the two ENS takes, and `targetErn` means a different thing in each: an EQS queue's
 * ERN for one, a plain email address for the other - what an EMAIL subscription delivers to is not a
 * euclid resource at all.
 *
 * `SNS` is deliberately not here, although euclid-ndk exports a `TOPIC` constant for it and the shared
 * {@link Subscription} shape mentions it: a topic subscribing to a topic is an **ESM** bucket
 * subscription's target type, and `ens subscribe` refuses it with "Unsupported subscription type (SQS or
 * EMAIL)". It was offered by this page until now, and never worked.
 */
export const QUEUE = 'SQS';
export const EMAIL = 'EMAIL';

/** What {@link Topic.status} reads while a topic is holding rather than fanning out. */
export const STOPPED = 'STOPPED';

/**
 * What a topic's EMAIL subscriptions have not sent yet: one message on its way to one address.
 *
 * Declared here rather than imported, because euclid-ndk carries nothing for emails at all - no DTO and no
 * `listEmails`. The shape is `handleListEmails`'s own, and two of its fields are conditional: a pending
 * email has a `nextAttemptAt` and a failed one usually an `expireAt`, so both are read as possibly absent
 * rather than trusted to be there.
 *
 * `body` is deliberately not among them: the server leaves it out, since an email's body is the topic
 * message it was made from and the message list already shows those.
 */
export interface TopicEmail {
    emailId: string;
    messageId: string;
    subscriptionErn: string;
    recipient: string;
    subject: string;
    status: string;
    /** Attempts started so far, the one in progress included. */
    attempts: number;
    lastError: string;
    /** When a pending email may be sent, or when a sending one's claim runs out. Absent on a failed one. */
    nextAttemptAt?: string;
    /** When a failed email is removed. Absent while it is still being tried. */
    expireAt?: string;
    created: string;
}

/**
 * The three things an email in the outbox can be.
 *
 * A sent one is none of them: it is deleted, which is what makes an empty outbox the healthy answer
 * rather than an empty table a page should apologise for.
 */
export const EMAIL_PENDING = 'PENDING';
export const EMAIL_SENDING = 'SENDING';
export const EMAIL_FAILED = 'FAILED';

/** How many of a topic's emails a page asks for. The server's own default, and its ceiling is 1000. */
export const DEFAULT_EMAIL_LIMIT = 100;

/** What the installation's own retention setting means when a topic asks for no particular one. */
export const INSTALLATION_RETENTION = 0;
/** Keep messages indefinitely. */
export const RETENTION_FOREVER = -1;

/** ENS - euclid's notification module: topics, the messages published to them, and subscriptions. */
@Injectable({providedIn: 'root'})
export class EnsService {

    constructor(private readonly http: EuclidHttpService, private readonly session: EuclidSessionService) {
    }

    listTopics(query: ListQuery): Observable<Page<Topic>> {
        return this.http.page<Topic>(TARGET, 'list-topics', 'topics', listPayload(query, 'name'));
    }

    /**
     * One topic, by ERN.
     *
     * What comes back is what a listing describes each of its own with, so this is the single-topic form
     * of a listing rather than another view of one. By ERN rather than by name, which `get-topic` also
     * takes: a details page was reached from a listing that already said which topic it meant, and a name
     * would be resolved again in the session's own namespace.
     */
    getTopic(ern: string): Observable<Topic> {
        return this.http.call<Record<string, unknown>>(TARGET, 'get-topic', {ern: ern}).pipe(
            map((response: Record<string, unknown>) => response['topic'] as Topic),
        );
    }

    createTopic(name: string, maxMessageLength = DEFAULT_MAX_MESSAGE_LENGTH): Observable<unknown> {
        return this.http.call(TARGET, 'create-topic', {name: name, maxMessageLength: maxMessageLength});
    }

    deleteTopic(ern: string): Observable<unknown> {
        return this.http.call(TARGET, 'delete-topic', {ern: ern});
    }

    getTopicMetadata(ern: string): Observable<unknown> {
        return this.http.call(TARGET, 'get-topic-metadata', {ern: ern});
    }

    /** Stops a topic delivering. Messages published while it is stopped are held, not lost. */
    stopTopic(ern: string): Observable<unknown> {
        return this.http.call(TARGET, 'stop-topic', {ern: ern});
    }

    /** Starts a topic, and releases whatever was held while it was stopped. */
    startTopic(ern: string): Observable<unknown> {
        return this.http.call(TARGET, 'start-topic', {ern: ern});
    }

    setTopicRetention(ern: string, retentionPeriod: number): Observable<unknown> {
        return this.http.call(TARGET, 'set-topic-retention', {ern: ern, retentionPeriod: retentionPeriod});
    }

    /** The largest message the topic accepts, in bytes. The server refuses zero and below. */
    setTopicMaxMessageLength(ern: string, maxMessageLength: number): Observable<unknown> {
        return this.http.call(TARGET, 'set-topic-max-message-length', {
            ern: ern,
            maxMessageLength: maxMessageLength,
        });
    }

    /**
     * Fans messages out again, to every subscriber the topic has now.
     *
     * Not a repair of a failed delivery: a subscriber that received one the first time receives it again,
     * so this is for a subscription that was added or fixed after the fact. `background` has the server
     * answer as soon as it has taken the work on, which a topic of any size wants.
     */
    resendMessages(ern: string, messageId = '', background = true): Observable<unknown> {
        return this.http.call(TARGET, 'resend-messages', {ern: ern, messageId: messageId, async: background});
    }

    /** Tags a topic. A key that is already tagged keeps its value - {@link setTopicTag} overwrites. */
    addTopicTag(ern: string, key: string, value: string): Observable<unknown> {
        return this.http.call(TARGET, 'add-topic-tag', {ern: ern, key: key, value: value});
    }

    /** Sets the value of a tag the topic already has - which is what editing one is. */
    setTopicTag(ern: string, key: string, value: string): Observable<unknown> {
        return this.http.call(TARGET, 'set-topic-tag', {ern: ern, key: key, value: value});
    }

    deleteTopicTag(ern: string, key: string): Observable<unknown> {
        return this.http.call(TARGET, 'delete-topic-tag', {ern: ern, key: key});
    }

    purgeTopic(ern: string): Observable<unknown> {
        return this.http.call(TARGET, 'purge-topic', {ern: ern});
    }

    /**
     * Empties every topic in scope.
     *
     * Narrowed to the session's namespace, which is the default ENS has - unlike EQS's `purge-all-queues`,
     * which spans the account. The two differ because each kept the default it shipped with, so this follows
     * the server rather than making them agree here.
     */
    purgeAllTopics(): Observable<unknown> {
        const session = this.session.session;
        return this.http.call(TARGET, 'purge-all-topics', {
            region: session?.region ?? '',
            accountId: session?.accountId ?? '',
            nameSpace: session?.namespace ?? '',
        });
    }

    // -- messages ------------------------------------------------------------------------------

    listMessages(topicErn: string, query: PageQuery): Observable<Page<TopicMessage>> {
        const payload = {topicErn: topicErn, ...pagePayload(query, 'created')};
        return this.http.page<TopicMessage>(TARGET, 'list-messages', 'messages', payload);
    }

    /**
     * One published message, by its ID, with its body and attributes on it.
     *
     * What the topic itself kept, which is not what any subscriber has: every subscription gets its own
     * copy on its own queue, and those are consumed independently of this. So reading one here neither
     * delivers it nor takes it away from anyone.
     */
    getMessage(messageId: string): Observable<TopicMessage> {
        return this.http.call<Record<string, unknown>>(TARGET, 'get-message', {messageId: messageId}).pipe(
            map((response: Record<string, unknown>) => response['message'] as TopicMessage),
        );
    }

    /**
     * Replaces a published message's body, leaving everything else about it alone.
     *
     * **Not wrapped by euclid-ndk, so the action name and payload here are inferred** - the same guess
     * {@link import("../../eqs/service/eqs.service.js").EqsService.updateMessageBody} makes, and it stands
     * or falls with it. 0.15.0 has no `updateMessageBody` in either module; its only write against a
     * published message is `set-message-attribute`.
     *
     * What this changes is the copy the topic is holding. Subscribers that already received the message
     * have their own copies on their own queues, and nothing here reaches those - {@link resendMessages}
     * is what fans the corrected body out to them.
     */
    updateMessageBody(messageId: string, body: string): Observable<unknown> {
        return this.http.call(TARGET, 'update-message-body', {messageId: messageId, body: body});
    }

    publishMessage(topicErn: string, body: string): Observable<unknown> {
        return this.http.call(TARGET, 'publish-message', {ern: topicErn, body: body, attributes: {}});
    }

    getMessageCount(ern: string): Observable<unknown> {
        return this.http.call(TARGET, 'get-message-count', {ern: ern});
    }

    /** Every subscription on a topic. An array rather than a page - a topic has a handful. */
    listSubscriptions(topicErn: string): Observable<Subscription[]> {
        return this.http.all<Subscription>(TARGET, 'list-subscriptions', 'subscriptions', {topicErn: topicErn});
    }

    /**
     * Delivers what arrives at this topic onward to a queue or an email address, from now on.
     *
     * `targetErn` is what the wire calls the target whichever kind it is: an EQS queue's ERN for
     * {@link QUEUE}, and an email address for {@link EMAIL}, which is not an ERN and is not resolved as
     * one. An address is checked when the subscription is made rather than at every send, so one the
     * installation would never deliver to - a domain outside `euclid.modules.ens.smtp.allowed-domains`, or
     * any address at all while `euclid.modules.ens.smtp.enabled` is off - is refused here and now, with
     * the server's own sentence saying which of the two it was.
     *
     * An EMAIL subscription sends every message published to the topic as a plain-text email, with the
     * message's `subject` attribute as the subject or the topic's name when it has none. What could not
     * be sent waits in the topic's outbox - `euclid-cli ens list-emails`.
     *
     * Subscribing the same target twice is not two subscriptions: the server derives a subscription's ERN
     * from the source, type and target and upserts it, so a repeat of the same triple leaves one row and
     * one delivery. What does arrive twice is the same queue subscribed to two *topics*, which no table
     * on one topic's page can show - that is a property of the queue, not of this topic.
     */
    subscribe(topicErn: string, targetErn: string, targetType = QUEUE): Observable<unknown> {
        return this.http.call(TARGET, 'subscribe', {
            sourceErn: topicErn,
            type: targetType,
            targetErn: targetErn,
        });
    }

    /**
     * What a topic's EMAIL subscriptions still have to send, or gave up on.
     *
     * Newest first, and an empty answer is the healthy one: a sent email is deleted, so what is here is
     * either waiting, in the middle of being sent, or finished with. A topic whose subscriptions are all
     * queues never has any.
     *
     * The whole outbox by default. `status` narrows it to one of {@link EMAIL_PENDING},
     * {@link EMAIL_SENDING} or {@link EMAIL_FAILED} - the server refuses anything else, and upper-cases
     * what it is given before checking.
     */
    listEmails(topicErn: string, status = '', limit = DEFAULT_EMAIL_LIMIT): Observable<TopicEmail[]> {
        return this.http.all<TopicEmail>(TARGET, 'list-emails', 'emails', {
            topicErn: topicErn,
            status: status,
            limit: limit,
        });
    }

    /** Removes a subscription, by the subscription's own ERN - not the topic's, and not the target's. */
    unsubscribe(ern: string): Observable<unknown> {
        return this.http.call(TARGET, 'unsubscribe', {ern: ern});
    }
}

/**
 * The topic's name out of its ERN, which is the last segment of one.
 *
 * A view that was handed an ERN by a route has no topic to read the name off until the server answers,
 * and a heading that says nothing until then is worse than one taken from the address.
 */
export function topicNameOf(ern: string): string {
    return ern.substring(ern.lastIndexOf(':') + 1);
}

/** The retention period as something readable, since 0 and -1 both mean something other than a duration. */
export function retentionLabel(seconds: number): string {
    if (seconds === RETENTION_FOREVER) {
        return 'forever';
    }
    if (seconds === INSTALLATION_RETENTION) {
        return 'installation default';
    }
    return seconds + 's';
}
