import {Component, EventEmitter, Input, Output, ChangeDetectionStrategy} from '@angular/core';
import {MatButtonModule} from '@angular/material/button';
import {MatDialog, MatDialogConfig} from '@angular/material/dialog';
import {MatIcon} from '@angular/material/icon';
import {MatTableModule} from '@angular/material/table';
import {MatTooltip} from '@angular/material/tooltip';
import type {Variant} from 'euclid-ndk';

import {
    FieldValue,
    ResourceAddData,
    ResourceAddDialog,
    ResourceField,
    textOf,
} from '../resource-add/resource-add.component';
import {textFrom} from '../text-utils';
import {ATTRIBUTE_VALUE_HINT, DEFAULT_VARIANT_TYPE, variantOf, VARIANT_TYPES} from '../variant-utils';

/**
 * One attribute on something that has not been sent yet.
 *
 * The name and the typed value, which is what the send is made of: `attributes` on the wire is an object of
 * name to {@link Variant}, whether it travels in a published message, a queued one or the header that
 * carries an object's. Kept as the variant rather than as the text somebody typed, because the text has
 * already been read by then - an attribute that could not be read never reaches the list, see
 * {@link variantOf} - so nothing downstream checks it again.
 */
export interface DraftAttribute {
    name: string;
    variant: Variant;
}

/** The attributes as the wire wants them: what every action that takes a map of them is handed. */
export function attributeMapOf(attributes: DraftAttribute[]): Record<string, Variant> {
    return Object.fromEntries(attributes.map(attribute => [attribute.name, attribute.variant]));
}

/**
 * What the dialog behind "Add attribute" asks for: a name, a value, and the type to store it under.
 *
 * The field-driven {@link ResourceAddDialog} rather than a dialog of its own, since this one really is
 * three fields - and the same three the ESM object page asks for when it adds an attribute to an object
 * that exists, which is deliberate: adding an attribute should not be a different act depending on what it
 * is being added to.
 */
const ATTRIBUTE_FIELDS: ResourceField[] = [
    {name: 'name', label: 'Name', required: true},
    {name: 'value', label: 'Value', hint: ATTRIBUTE_VALUE_HINT},
    {name: 'type', label: 'Type', type: 'select', options: VARIANT_TYPES, value: DEFAULT_VARIANT_TYPE},
];

/** Narrower than the dialog it opens over: three short fields, and it reads as belonging to that one. */
const ATTRIBUTE_DIALOG_WIDTH = '560px';
const ATTRIBUTE_DIALOG_MAX_WIDTH = '92vw';

/**
 * The attributes being put on a message or an object, with the two actions that change the list.
 *
 * One component for the three dialogs that collect them - publishing to a topic, sending to a queue and
 * storing an object - because it is the same list of the same thing in all three: euclid keeps `Variant` in
 * `Dto::COM` rather than in a module, and a person adding an attribute is doing one act whichever dialog
 * they are in. What differs is only what the attributes are *for*, which the host passes as {@link note}.
 *
 * The list is the host's - this emits it rather than keeping it - so that the dialog around it sends what
 * is on screen without asking a child for it.
 */
@Component({
    selector: 'attribute-list',
    templateUrl: './attribute-list.component.html',
    styleUrls: ['./attribute-list.component.scss'],
    standalone: true,
    changeDetection: ChangeDetectionStrategy.Eager,
    imports: [MatButtonModule, MatIcon, MatTableModule, MatTooltip],
})
export class AttributeListComponent {

    @Input() attributes: DraftAttribute[] = [];

    /** What these attributes are for, in the host's own words, under the list. Empty says nothing. */
    @Input() note = '';

    /** What one of these is called where it is going: "message" or "object", for the sentences below. */
    @Input() subject = 'message';

    @Output() readonly attributesChange = new EventEmitter<DraftAttribute[]>();

    /** Why the last attribute was not added, until another is added or one is removed. */
    attributeError = '';

    protected readonly columns = ['name', 'type', 'value', 'actions'];
    protected readonly textFrom = textFrom;

    constructor(private readonly dialog: MatDialog) {
    }

    /**
     * Asks for one attribute and keeps it, or says why it was not kept.
     *
     * A name the list already has is turned down rather than overwriting what is in it: the list is on
     * screen, so replacing a row from a dialog that said "add" would change a value somebody can see
     * without saying which. Removing it and adding it again is how a value is corrected, and is two clicks.
     */
    add(): void {
        const dialogConfig = new MatDialogConfig();
        dialogConfig.disableClose = true;
        dialogConfig.autoFocus = true;
        dialogConfig.width = ATTRIBUTE_DIALOG_WIDTH;
        dialogConfig.maxWidth = ATTRIBUTE_DIALOG_MAX_WIDTH;
        dialogConfig.data = {title: 'Add an attribute', fields: ATTRIBUTE_FIELDS, confirm: 'Add'} as ResourceAddData;

        this.dialog.open(ResourceAddDialog, dialogConfig).afterClosed()
            .subscribe((values: Record<string, FieldValue> | undefined) => {
                if (values) {
                    this.take(textOf(values['name']).trim(), textOf(values['type']), textOf(values['value']));
                }
            });
    }

    remove(attribute: DraftAttribute): void {
        this.attributeError = '';
        this.attributesChange.emit(this.attributes.filter(row => row !== attribute));
    }

    /** What the attribute dialog answered with, read and kept - or the reason it was not. */
    private take(name: string, type: string, value: string): void {
        if (this.attributes.some(row => row.name === name)) {
            this.attributeError = `This ${this.subject} already has an attribute called ${name}.`;
            return;
        }
        const variant = variantOf(type, value);
        if (typeof variant === 'string') {
            this.attributeError = variant;
            return;
        }
        this.attributeError = '';
        this.attributesChange.emit([...this.attributes, {name: name, variant: variant}]);
    }
}
