import {ResourceField} from '../../../shared/resource-add/resource-add.component';

/**
 * What changing a user's address asks for: the address, and nothing else.
 *
 * Administrator-only at the server, and not a thing a user does for themselves - `change-email` takes
 * the user it is for, so there is no "mine" form of it the way there is for a password.
 *
 * The current address is what the field starts on, because this is nearly always a correction of one
 * character rather than a different address altogether. euclid refuses the address the user already has
 * - two identical values is a form filled in twice rather than a retry - so leaving the field alone and
 * confirming is answered rather than quietly accepted.
 *
 * Shared because the user list and the user details page ask the same thing the same way, as they do for
 * a password - see {@link import("../service/eam.service.js").EamService.changeEmail}.
 */
export function emailFields(email: string): ResourceField[] {
    return [{
        name: 'email',
        label: 'Email',
        required: true,
        value: email,
        hint: 'Where euclid writes to this user. On an installation that verifies addresses, a user who has'
            + ' not verified theirs yet is emailed a code at the new one on their next login - which is how a'
            + ' mistyped address is put right.',
    }];
}

/** The title that dialog carries, which names whose address is being changed. */
export function changeEmailTitle(userId: string): string {
    return 'Change the email address of ' + userId;
}
