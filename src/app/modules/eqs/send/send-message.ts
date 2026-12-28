import {MatDialog} from '@angular/material/dialog';

import {askForMessage, MessageRequest} from '../../../shared/message/message-dialog.component';

/**
 * Asks what to send to a queue, and hands it to the page that asked.
 *
 * The shared message dialog, which ENS opens too: sending to a queue and publishing to a topic take the
 * same two arguments in the same two shapes, and only the words differ. These are the words - what a body
 * means on a queue, and what attributes are for there, which is travelling with the message to whoever
 * receives it rather than deciding who does.
 *
 * `maxMessageLength` is the queue's own, resolved by the caller to the installation default for a queue
 * that stores zero, so the dialog can turn a file down while it is being chosen.
 */
export function askToSend(
    dialog: MatDialog,
    queueName: string,
    maxMessageLength: number,
    taken: (request: MessageRequest) => void,
): void {
    askForMessage(
        dialog,
        {
            title: 'Send to ' + queueName,
            confirm: 'Send',
            target: 'queue',
            maxBodyLength: maxMessageLength,
            bodyNote: "What a consumer receives, byte for byte. Only this is measured against the queue's"
                + ' maximum message length; the attributes travel alongside it rather than against it.',
            attributeNote: 'Attributes come back on the received message, next to the body rather than in'
                + ' it - which is what lets a consumer route or filter what it has taken without parsing'
                + ' the payload first. They are the sender\'s own; euclid\'s envelope is a second map that'
                + ' travels beside them and is not set from here.',
        },
        taken,
    );
}
