import {MatDialog} from '@angular/material/dialog';

import {askForMessage, MessageRequest} from '../../../shared/message/message-dialog.component';

/**
 * Asks what to publish to a topic, and hands it to the page that asked.
 *
 * The shared message dialog, which EQS opens too: publishing to a topic and sending to a queue take the
 * same two arguments in the same two shapes, and only the words differ. These are the words - what a body
 * means on a topic, and what attributes are for there, which is filtering rather than passing data on.
 *
 * `maxMessageLength` is the topic's own, resolved by the caller to the installation default for a topic
 * that stores zero, so the dialog can turn a file down while it is being chosen.
 */
export function askToPublish(
    dialog: MatDialog,
    topicName: string,
    maxMessageLength: number,
    taken: (request: MessageRequest) => void,
): void {
    askForMessage(
        dialog,
        {
            title: 'Publish to ' + topicName,
            confirm: 'Publish',
            target: 'topic',
            maxBodyLength: maxMessageLength,
            bodyNote: "What the subscribers receive, byte for byte. Only this is measured against the"
                + " topic's maximum message length; the attributes travel alongside it rather than against"
                + ' it.',
            attributeNote: 'Attributes travel with the message onto every queue it is delivered to, and are'
                + ' what a subscription filter matches on - so they are how one topic feeds subscribers that'
                + ' each want part of what is published to it. A filter matches the value as text, whatever'
                + ' the type it is stored under; a binary attribute matches nothing.',
        },
        taken,
    );
}
