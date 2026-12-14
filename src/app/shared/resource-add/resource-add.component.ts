import {Component, Inject} from '@angular/core';
import {
    MAT_DIALOG_DATA,
    MatDialogActions,
    MatDialogClose,
    MatDialogContent,
    MatDialogRef,
    MatDialogTitle,
} from '@angular/material/dialog';
import {FormsModule} from '@angular/forms';
import {MatButton} from '@angular/material/button';
import {MatFormField, MatHint, MatLabel} from '@angular/material/form-field';
import {MatInput} from '@angular/material/input';
import {MatCheckbox} from '@angular/material/checkbox';
import {MatOption, MatSelect} from '@angular/material/select';

import {byteConversion} from '../byte-utils.component';

/**
 * What a field answers with.
 *
 * `File` is here because one field type cannot be typed into: a local file is picked, and what the
 * action behind the dialog is handed is the file itself rather than a path - a browser never tells a
 * page where a file came from, only what is in it.
 */
export type FieldValue = string | number | boolean | File | null;

/**
 * One thing a create dialog asks for.
 *
 * Or, for a `note`, one thing it says before asking: not every dialog can be understood from its
 * fields. What a redeploy does to the instances that are running is the case this was added for - it
 * belongs above the form rather than hanging off one field, since it is true of all of them together.
 * A note carries its text in {@link label}, answers with nothing, and is never required.
 */
export interface ResourceField {
    name: string;
    label: string;
    type?: 'text' | 'password' | 'number' | 'boolean' | 'select' | 'file' | 'note';
    hint?: string;
    required?: boolean;
    options?: string[];
    /**
     * What the arrows move a number field by, and what counts as a valid value in it.
     *
     * Numbers only, and only worth giving where the field is not whole: an input left to itself steps
     * by one, which marks a CPU limit of `1.5` invalid and offers no way to reach it with the arrows.
     */
    step?: number;
    /** What the file picker offers by default, as an `accept` list: `.jar,.zip`. Files only. */
    accept?: string;
    value?: string | number | boolean;
}

/** What a create dialog is: a title, and the fields the action behind it takes. */
export interface ResourceAddData {
    title: string;
    fields: ResourceField[];
    confirm?: string;
}

/**
 * Creating a resource, for the nine modules whose create action is a handful of named arguments.
 *
 * One dialog driven by field descriptors rather than nine near-identical ones, because that is all the
 * difference between them: a bucket needs a name, a key a name and a description, an account an ID as
 * well. A module whose create is genuinely more than a form - an application, with its runtime, artifact
 * and scaling - gets its own dialog instead of bending this one.
 */
@Component({
    selector: 'resource-add-dialog',
    templateUrl: './resource-add.component.html',
    styleUrls: ['./resource-add.component.scss'],
    standalone: true,
    imports: [
        FormsModule,
        MatDialogTitle,
        MatDialogContent,
        MatDialogActions,
        MatDialogClose,
        MatButton,
        MatFormField,
        MatLabel,
        MatHint,
        MatInput,
        MatCheckbox,
        MatSelect,
        MatOption,
    ],
})
export class ResourceAddDialog {

    /** The field values, keyed by field name - which is what the dialog answers with. */
    values: Record<string, FieldValue> = {};

    protected readonly byteConversion = byteConversion;

    constructor(
        private readonly dialogRef: MatDialogRef<ResourceAddDialog>,
        @Inject(MAT_DIALOG_DATA) public readonly data: ResourceAddData,
    ) {
        for (const field of data.fields) {
            // A note is not asked for, so it is not answered: giving it a value would hand the action
            // behind the dialog a key it has to know to ignore.
            if (field.type === 'note') {
                continue;
            }
            this.values[field.name] = field.value
                ?? (field.type === 'boolean' ? false : field.type === 'number' ? 0 : field.type === 'file' ? null : '');
        }
    }

    /** Whether every required field has been filled in. A file field wants a file, not a name. */
    get valid(): boolean {
        return this.data.fields
            .filter(field => field.required && field.type !== 'note')
            .every(field => field.type === 'file'
                ? this.fileOf(field.name) !== null
                : String(this.values[field.name] ?? '').trim().length > 0);
    }

    /** The file picked for one field, or null while none has been. */
    fileOf(name: string): File | null {
        const value = this.values[name];
        return value instanceof File ? value : null;
    }

    /**
     * Takes the file the browser was asked for.
     *
     * One file: what these fields stand for is an artifact or a document, and a picker that allowed
     * several would leave the action behind the dialog to decide which of them was meant.
     */
    choose(name: string, event: Event): void {
        this.values[name] = (event.target as HTMLInputElement).files?.[0] ?? null;
    }

    save(): void {
        if (this.valid) {
            this.dialogRef.close(this.values);
        }
    }
}
