import {Component, Inject, ChangeDetectionStrategy} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {MatButtonModule} from '@angular/material/button';
import {
    MAT_DIALOG_DATA,
    MatDialog,
    MatDialogActions,
    MatDialogClose,
    MatDialogConfig,
    MatDialogContent,
    MatDialogRef,
    MatDialogTitle,
} from '@angular/material/dialog';
import {MatTabsModule} from '@angular/material/tabs';
import {MatTooltip} from '@angular/material/tooltip';
import type {Variant} from 'euclid-ndk';

import {AttributeListComponent, attributeMapOf, DraftAttribute} from '../attributes/attribute-list.component';
import {byteConversion} from '../byte-utils.component';

/**
 * What the dialog needs to open, and what the two modules that open it differ by.
 *
 * `target` is the word for what the message is going to - a topic or a queue - and is read twice: once in
 * the sentences the dialog writes, and once as the name of the action that changes the limit, which is
 * `set-<target>-max-message-length` in both modules.
 *
 * `maxBodyLength` is that limit, resolved by the page that opened the dialog: a topic or queue storing zero
 * is one created before the field existed, and the server measures those against the installation default.
 * It is here so that a file too big to send is turned down while it is being chosen, in the words the
 * server would have used, rather than read into the box and refused a round trip later.
 */
export interface MessageDialogData {
    title: string;
    confirm: string;
    target: string;
    maxBodyLength: number;
    bodyNote: string;
    attributeNote: string;
}

/** What the dialog answers with, which is the message itself. */
export interface MessageRequest {
    body: string;
    attributes: Record<string, Variant>;
}

/** As wide as the field dialogs, since what sets that width is a sentence of explanation. */
const MESSAGE_DIALOG_WIDTH = '720px';
const MESSAGE_DIALOG_MAX_WIDTH = '92vw';

/**
 * A message with a body and attributes: publishing one to a topic, or sending one to a queue.
 *
 * One dialog for both, because they are one act. ENS and EQS take the same two arguments in the same two
 * shapes - a string body and a map of {@link Variant} - and the wording is all that separates "publish" from
 * "send"; a second copy of this would be a second place for the file rules and the attribute table to drift.
 *
 * Its own component rather than the field-driven
 * {@link import("../resource-add/resource-add.component.js").ResourceAddDialog}, for the reason that
 * dialog's own note gives: a form of fields expresses an action whose arguments are values, and one of
 * these two is not a value but a list built up inside the dialog.
 *
 * Two tabs, because the two halves are read at different times and neither is a line: a body is a document,
 * and attributes are a table of what a consumer will filter on. The body is first and is what the dialog
 * opens on - a message with no attributes is the common one, and it stays a box and a button.
 *
 * Nothing here calls the server. The dialog collects a {@link MessageRequest} and the page that opened it
 * sends - see {@link askForMessage} - so the snackbar, the error and the reload are the page's, as they are
 * for every other action.
 */
@Component({
    selector: 'message-dialog',
    templateUrl: './message-dialog.component.html',
    styleUrls: ['./message-dialog.component.scss'],
    standalone: true,
    changeDetection: ChangeDetectionStrategy.Eager,
    imports: [
        FormsModule,
        MatDialogTitle,
        MatDialogContent,
        MatDialogActions,
        MatDialogClose,
        MatButtonModule,
        MatTabsModule,
        MatTooltip,
        AttributeListComponent,
    ],
})
export class MessageDialog {

    body = '';

    attributes: DraftAttribute[] = [];

    /** The file the body was last filled in from, which is what the row beside the button reports. */
    fileName = '';
    fileSize = 0;

    /** Why the last file was not taken, until another is chosen. */
    bodyError = '';

    protected readonly byteConversion = byteConversion;

    constructor(
        private readonly dialogRef: MatDialogRef<MessageDialog>,
        @Inject(MAT_DIALOG_DATA) public readonly data: MessageDialogData,
    ) {
    }

    /** The count in the tab's own label, so the other tab says how many are over there. */
    get attributesLabel(): string {
        return this.attributes.length > 0 ? `Attributes (${this.attributes.length})` : 'Attributes';
    }

    get valid(): boolean {
        return this.body.trim().length > 0;
    }

    /**
     * Fills the body in from a file on disk.
     *
     * Read as text, because a message body is text: both modules carry it as a JSON string, so there is no
     * byte in it that is not a character. A file that does not decode as text is turned down rather than
     * sent as replacement characters - what that is for is an ESM object, which is bytes all the way
     * through.
     *
     * The box is filled rather than the file being held and sent as it is, so that what was loaded can be
     * read, corrected and sent, and so that what the dialog sends is always what is on screen.
     */
    chooseFile(event: Event): void {
        const picker = event.target as HTMLInputElement;
        const chosen = picker.files?.[0] ?? null;

        // Cleared, or the same file cannot be chosen twice: a browser reports a change only when the
        // selection differs, so a file corrected on disk and picked again would arrive as nothing at all.
        picker.value = '';
        if (!chosen) {
            return;
        }

        // The server's own sentence, before the round trip that would say it: the body alone is measured
        // against this, and the bytes of the file are the bytes of the body.
        if (chosen.size > this.data.maxBodyLength) {
            this.bodyError = `${chosen.name} is ${byteConversion(chosen.size)}, and this ${this.data.target}`
                + ` accepts ${byteConversion(this.data.maxBodyLength)} - see`
                + ` set-${this.data.target}-max-message-length.`;
            return;
        }
        void chosen.text().then(text => this.takeBody(chosen, text));
    }

    send(): void {
        if (!this.valid) {
            return;
        }
        this.dialogRef.close({body: this.body, attributes: attributeMapOf(this.attributes)} as MessageRequest);
    }

    /**
     * What the file turned out to hold, kept as the body - or the reason it was not.
     *
     * A NUL settles it, which is the same test the object page uses to decide whether what came back can be
     * shown as text: `File.text()` decodes as UTF-8 and never fails, putting a replacement character where
     * a byte did not fit, so a JPEG arrives as several thousand of those with NULs among them rather than
     * as an error. Sent, that would be a message whose body is not what the file holds.
     */
    private takeBody(file: File, text: string): void {
        if (text.includes('\u0000')) {
            this.bodyError = `${file.name} is not text, as far as this can tell - it holds bytes that are no`
                + ' character at all, and a message body is text. A file of bytes belongs in a bucket.';
            return;
        }
        this.body = text;
        this.fileName = file.name;
        this.fileSize = file.size;
        this.bodyError = '';
    }
}

/**
 * Opens the dialog, and hands what it answered with to the page that asked.
 *
 * Here rather than at each page that sends a message, so that the same act is the same dialog at the same
 * size wherever it is started from - four pages between the two modules.
 */
export function askForMessage(
    dialog: MatDialog,
    data: MessageDialogData,
    taken: (request: MessageRequest) => void,
): void {
    const dialogConfig = new MatDialogConfig();
    dialogConfig.disableClose = true;
    // The box rather than the first thing that can be tabbed to, which is the file button: the common
    // message is one somebody types, and it should be typeable the moment the dialog is open.
    dialogConfig.autoFocus = 'textarea.payload';
    dialogConfig.width = MESSAGE_DIALOG_WIDTH;
    dialogConfig.maxWidth = MESSAGE_DIALOG_MAX_WIDTH;
    dialogConfig.data = data;

    dialog.open(MessageDialog, dialogConfig).afterClosed()
        .subscribe((request: MessageRequest | undefined) => {
            if (request) {
                taken(request);
            }
        });
}
