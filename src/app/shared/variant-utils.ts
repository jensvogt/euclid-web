import type {Variant} from 'euclid-ndk';

/**
 * The typed value euclid stores an attribute as, and reading one back from what somebody typed.
 *
 * One file for the three modules that have attributes, because they have the same one: a queue message
 * attribute, a topic message attribute and a stored object's attribute are the same `Variant` on the wire,
 * which is why the server keeps it in `Euclid::Dto::COM` rather than in a module. A dialog that asks for
 * one should therefore refuse the same values with the same words wherever it is - what is being typed is
 * the same thing.
 */

/**
 * The types euclid stores an attribute under, as a type field offers them.
 *
 * Offered whole rather than narrowed to the two anybody types by hand, because a dialog that edits an
 * attribute starts from the type it already has: a list without `binary` in it would silently turn a binary
 * attribute into a string the first time somebody corrected its value.
 */
export const VARIANT_TYPES = ['string', 'int', 'long', 'float', 'double', 'bool', 'binary'];

/** What a type field starts at: the type most attributes are, and the one that cannot be mistyped. */
export const DEFAULT_VARIANT_TYPE = 'string';

/** What a value field says about itself, since what is valid in it is whatever the type field says. */
export const ATTRIBUTE_VALUE_HINT = 'Read as the type says: true or false for a bool, base64 for binary.';

/**
 * What was typed, as the typed value euclid stores - or the sentence saying why it is not one.
 *
 * A string for the failure rather than a thrown error or a null, for the same reason `filterFrom` on the
 * topic page returns one: the caller has to tell the two apart, and the reason is what reaches the person
 * who typed it.
 *
 * **Checked here rather than left to the server, which does not check it at all.** `Dto::COM::Variant`
 * reads `value` strictly under the tag it was handed - `as_int64()` for an `int`, `as_bool()` for a `bool`,
 * `as_string()` for a `binary` - and Boost's accessors throw rather than convert, so a value that does not
 * match its tag fails *inside* the server instead of coming back as a 400 saying so. Every refusal here is
 * one of those.
 *
 * The awkward one is `double` and `float`. JSON has no way to write a whole number that stays a decimal -
 * `JSON.stringify(2.0)` is `"2"`, which Boost parses as an integer - so a whole number simply cannot be
 * sent as one, whether it was typed `2` or `2.0`, and it is turned down with the reason rather than quietly
 * stored as a `long`. Anything that is not whole goes through untouched.
 */
export function variantOf(type: string, value: string): Variant | string {
    // The value as it was typed, spaces and all, for a string: trimming it would be editing something
    // somebody meant, and a string is the one type whose whitespace is part of the value. Every other type
    // is read from the text with the spaces off it, where they are nothing but typing.
    if (type === DEFAULT_VARIANT_TYPE || !VARIANT_TYPES.includes(type)) {
        return {type: DEFAULT_VARIANT_TYPE, value: value};
    }

    const text = value.trim();
    if (text.length === 0) {
        return `An attribute stored as ${type} needs a value. Only a string may be empty.`;
    }

    switch (type) {
        case 'int':
        case 'long': {
            const number = Number(text);
            if (!Number.isInteger(number)) {
                return `An attribute stored as ${type} is a whole number, and "${value}" is not one.`;
            }
            return {type: type, value: number};
        }
        case 'float':
        case 'double': {
            const number = Number(text);
            if (!Number.isFinite(number)) {
                return `An attribute stored as ${type} is a number, and "${value}" is not one.`;
            }
            if (Number.isInteger(number)) {
                return `${text} is a whole number, and JSON has no way to send one of those as a ${type}:`
                    + ` ${number}.0 is written ${number}, which the server reads as an integer and then`
                    + ` refuses under a ${type} tag. Store it as a long, or give a value that is not whole.`;
            }
            return {type: type, value: number};
        }
        case 'bool': {
            const lowered = text.toLowerCase();
            if (lowered !== 'true' && lowered !== 'false') {
                return `An attribute stored as bool is true or false, and "${value}" is neither.`;
            }
            return {type: type, value: lowered === 'true'};
        }
        default: {
            // Binary, which is base64 as the server reads it: it decodes the string it is given, and a
            // value that is not base64 at all would be stored as whatever those characters decode to.
            if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) {
                return 'An attribute stored as binary is base64 here, and this is not base64 - the server'
                    + ' decodes what it is given rather than checking it.';
            }
            return {type: type, value: text};
        }
    }
}
