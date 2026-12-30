import {Directive, inject} from '@angular/core';
import {Router} from '@angular/router';
import {MatDialog, MatDialogConfig} from '@angular/material/dialog';
import {MatSnackBar} from '@angular/material/snack-bar';
import {Observable} from 'rxjs';

import {ConfirmData, ConfirmDialog} from '../confirm/confirm.component';
import {parentRouteOf} from '../metrics/euclid-modules';
import {FieldValue, ResourceAddData, ResourceAddDialog, ResourceField} from '../resource-add/resource-add.component';

/**
 * How wide a dialog asking for fields is.
 *
 * A fixed width rather than a share of the window, because what sets it is the text in it and not the
 * screen it is on: a field's hint says what a figure means and what the server will do with it, and
 * those sentences read at a width of their own. A percentage made a dialog on a wide screen too wide
 * for a sentence and one on a narrow screen too narrow to fit a hint in three lines.
 *
 * `maxWidth` is in viewport units so a small window still gets the whole dialog rather than one that
 * reaches past its edges; Material's own default of `80vw` would not come into play below 900px.
 */
const DIALOG_WIDTH = '720px';
const DIALOG_MAX_WIDTH = '92vw';

/**
 * What a view that acts on euclid's resources does, whatever shape it has.
 *
 * Every such view ends an action the same way - ask if it cannot be undone, call the module service, read
 * back what is now wrong, and say what happened - and none of that depends on whether the view is a page
 * of rows or one resource. {@link import("../list/euclid-list.component.js").EuclidListComponent} is the
 * first kind and the bucket details page is the second; the part they share lives here rather than being
 * written twice with the second copy drifting.
 *
 * What a subclass owes this class is {@link load}: the one thing only it knows is what "read it again"
 * means for what it is showing.
 */
@Directive()
export abstract class EuclidResourceComponent {

    protected readonly dialog = inject(MatDialog);
    protected readonly snackBar = inject(MatSnackBar);
    protected readonly router = inject(Router);

    /** When this view last read what it shows, which is what the footer reports. */
    lastUpdate: Date = new Date();

    /** Reads again whatever this view is showing. */
    abstract load(): void;

    refresh(): void {
        this.load();
    }

    /**
     * Goes up a level rather than back through history.
     *
     * The two differ as soon as somebody moves sideways: users, then groups, then accounts are three
     * pages at the same level, and history would walk back through all of them one click at a time. Up
     * from any of them is the main dashboard - see {@link parentRouteOf}. The browser's own back button
     * is still there for retracing steps, and this one is for leaving.
     */
    back(): void {
        void this.router.navigateByUrl(parentRouteOf(this.router.url));
    }

    /**
     * Runs one action, reads back what it changed, and says what happened.
     *
     * Every mutation in these views ends the same way - what is on screen is now wrong, and the user wants
     * to know it worked - and an error has to reach the snackbar rather than only the console, because the
     * server's sentence is the only thing that says which of several things went wrong.
     *
     * `message` is a sentence, or one made from what the server answered: an action taken on in the
     * background has nothing to report except what it took on, and "Done" is the wrong word for it.
     *
     * `done` is the reload by default, and is given instead by the actions that leave the view behind:
     * deleting the resource a detail page is about makes reloading that page an error rather than a
     * refresh, so it navigates away instead.
     */
    protected run<T>(
        action: Observable<T>,
        message: string | ((result: T) => string),
        done: () => void = () => this.load(),
    ): void {
        action.subscribe({
            next: (result: T) => {
                done();
                this.snackBar.open(typeof message === 'string' ? message : message(result), 'Done', {duration: 5000});
            },
            error: (error: Error) => this.snackBar.open(error.message, 'Failed', {duration: 10000}),
        });
    }

    /** The same, behind a confirmation, for what cannot be undone. */
    protected confirmThen<T>(
        confirm: ConfirmData,
        action: Observable<T>,
        message: string | ((result: T) => string),
        done?: () => void,
    ): void {
        const dialogConfig = new MatDialogConfig();
        dialogConfig.autoFocus = true;
        dialogConfig.width = '30%';
        dialogConfig.minWidth = '320px';
        dialogConfig.data = confirm;

        this.dialog.open(ConfirmDialog, dialogConfig).afterClosed().subscribe(confirmed => {
            if (confirmed) {
                this.run(action, message, done);
            }
        });
    }

    /**
     * Asks for the fields an action takes, and hands them to `create` if the user went through with it.
     *
     * `confirm` is what the button that does it says, and is worth giving whenever the action is not a
     * creation: the dialog says "Create" otherwise, which is the wrong word for renaming something or
     * changing a value it already has.
     *
     * `message` may be made from what the server answered, as {@link run} allows: an action whose answer
     * carries something the user needs - how long a code is good for, say - has nothing to say that a
     * fixed sentence could.
     */
    /**
     * Asks for the same fields {@link addThen} does, and hands them back rather than sending anything.
     *
     * For the dialogs whose answer is not a request: narrowing what a page is showing is a question put
     * to the view, and running it through an action would report "done" for work the server was never
     * asked to do.
     */
    protected askThen(
        title: string,
        fields: ResourceField[],
        confirm: string,
        taken: (values: Record<string, FieldValue>) => void,
    ): void {
        const dialogConfig = new MatDialogConfig();
        dialogConfig.disableClose = true;
        dialogConfig.autoFocus = true;
        dialogConfig.width = DIALOG_WIDTH;
        dialogConfig.maxWidth = DIALOG_MAX_WIDTH;
        dialogConfig.data = {title: title, fields: fields, confirm: confirm} as ResourceAddData;

        this.dialog.open(ResourceAddDialog, dialogConfig).afterClosed()
            .subscribe((values: Record<string, FieldValue> | undefined) => {
                if (values) {
                    taken(values);
                }
            });
    }

    protected addThen(
        title: string,
        fields: ResourceField[],
        create: (values: Record<string, FieldValue>) => Observable<unknown>,
        message: string | ((result: unknown) => string),
        confirm?: string,
        done?: () => void,
    ): void {
        const dialogConfig = new MatDialogConfig();
        dialogConfig.disableClose = true;
        dialogConfig.autoFocus = true;
        dialogConfig.width = DIALOG_WIDTH;
        dialogConfig.maxWidth = DIALOG_MAX_WIDTH;
        dialogConfig.data = {title: title, fields: fields, confirm: confirm} as ResourceAddData;

        this.dialog.open(ResourceAddDialog, dialogConfig).afterClosed()
            .subscribe((values: Record<string, FieldValue> | undefined) => {
                if (values) {
                    this.run(create(values), message, done);
                }
            });
    }
}
