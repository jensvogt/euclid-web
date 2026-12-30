import {Component, inject, ChangeDetectionStrategy} from '@angular/core';
import type {User} from 'euclid-ndk';

import {dateConversion} from '../../../shared/date-utils.component';
import {EuclidSessionService} from '../../../services/euclid-session.service';
import {EuclidListComponent} from '../../../shared/list/euclid-list.component';
import {EUCLID_LIST_IMPORTS} from '../../../shared/list/list-imports';
import {ListFeature} from '../../../shared/list/list-feature';
import {changeEmailTitle, emailFields} from '../email/change-email';
import {passwordFields, withMatchingPassword} from '../password/change-password';
import {awaitsVerification, EamService, RegistrationCode} from '../service/eam.service';
import {eamUserListFeature} from './state/eam-user-list.state';
import {textOf} from '../../../shared/resource-add/resource-add.component';

/** The users, and what each of them has been granted. */
@Component({
    selector: 'eam-user-list',
    templateUrl: './eam-user-list.component.html',
    styleUrls: ['../../../shared/list/list.component.scss'],
    standalone: true,
    changeDetection: ChangeDetectionStrategy.Eager,
    imports: [EUCLID_LIST_IMPORTS],
})
export class EamUserListComponent extends EuclidListComponent<User> {

    override readonly feature: ListFeature<User> = eamUserListFeature;
    // No grants column: euclid 0.8 took `accountGrants` off the user and made a grant a thing in its own
    // right, held by a user or by a group they are in. What a user may do is no longer readable from the
    // user, and a column that listed it would have to ask `list-grants` per row.
    override readonly columns = ['userId', 'email', 'accountId', 'created', 'actions'];

    protected readonly dateConversion = dateConversion;

    /**
     * Whether a row's user has still to verify their address - the one state that keeps them out.
     *
     * Shown in the email cell rather than as a column of its own: it is a fact about that address, and
     * the address is what has to change when the answer is "no because it was mistyped". A sortable
     * column would also promise an order `list-users` does not sort by.
     */
    protected readonly awaitsVerification = awaitsVerification;

    /** Who is logged in, which is what says whether a row is the user's own. */
    private readonly session = inject(EuclidSessionService);

    constructor(private readonly eamService: EamService) {
        super();
    }

    /**
     * The account and region default to the session's own, which is what the server does with them too.
     *
     * The verification code is for an installation that verifies email addresses, and is optional even
     * there - which is why the field says what leaving it empty means rather than being hidden. The code
     * is emailed to the user, so an administrator creating somebody usually does not have one; without
     * it that user is asked for a code on their first login instead. "Send registration code" in the
     * menu is how to get one in advance, for an address an administrator can read.
     */
    createUser(): void {
        this.addThen(
            'Create user',
            [
                {name: 'userId', label: 'User ID', required: true},
                {name: 'password', label: 'Password', type: 'password', required: true},
                {name: 'email', label: 'Email'},
                {name: 'isAdmin', label: 'Administrator', type: 'boolean'},
                {
                    name: 'verificationCode',
                    label: 'Verification code',
                    hint: 'Only if this address was verified in advance with "Send registration code". Leave it'
                        + ' empty and, on an installation that verifies addresses, the user is asked for a code'
                        + ' on their first login.',
                },
            ],
            values => this.eamService.register(
                textOf(values['userId']),
                textOf(values['password']),
                textOf(values['email']),
                Boolean(values['isAdmin']),
                textOf(values['verificationCode']),
            ),
            'User created',
        );
    }

    /**
     * Emails a verification code for an address that is about to be registered.
     *
     * Before the user, not after: the code this sends is the one "Create user" takes, and a user created
     * with it is never asked for another. For the ordinary way round - the user entering a code on their
     * first login - nothing has to be done here at all.
     *
     * Nothing in the list changes, so it is not read again. What the answer carries is how long the code
     * is good for, which is the one thing worth saying back: whoever sends it has to get it to the user
     * before it expires.
     */
    sendRegistrationCode(): void {
        this.addThen(
            'Send registration code',
            [
                {
                    name: 'userId',
                    label: 'User ID',
                    required: true,
                    hint: 'The ID this user will be created with. A code belongs to one user ID and one address.',
                },
                {
                    name: 'email',
                    label: 'Email',
                    required: true,
                    hint: 'Exactly as "Create user" will be given it.',
                },
            ],
            values => this.eamService.sendRegistrationCode(textOf(values['userId']), textOf(values['email'])),
            (result: unknown) => {
                const sent = result as RegistrationCode;
                return `Code sent to ${sent.email}, good for ${Math.round((sent.expiresIn || 0) / 60)} minutes`;
            },
            'Send',
            // Nobody was created, so there is nothing new to read.
            () => undefined,
        );
    }

    /**
     * Sets a new password: a reset for anybody else, a change for yourself.
     *
     * Two things behind one menu item, because euclid tells them apart by what the request carries and
     * the page knows which this is. Resetting somebody else's needs no old password - being an
     * administrator is the proof; your own needs one, so that a token left behind cannot be turned into
     * the account itself.
     */
    changePassword(user: User): void {
        const own = user.userId === this.session.session?.userId;
        this.addThen(
            own ? 'Change your password' : 'Reset the password for ' + user.userId,
            passwordFields(own),
            values => withMatchingPassword(values, password => own
                ? this.eamService.changeOwnPassword(textOf(values['oldPassword']), password)
                : this.eamService.resetPassword(user.userId, password)),
            own ? 'Password changed' : 'Password reset',
            own ? 'Change' : 'Reset',
        );
    }

    /**
     * Changes the address euclid writes to for this user. Administrator only.
     *
     * Here as well as on the details page because it is how a mistyped address is put right, and a
     * mistyped address is noticed while reading the list - the column it is wrong in is right there.
     */
    changeEmail(user: User): void {
        this.addThen(
            changeEmailTitle(user.userId),
            emailFields(user.email),
            values => this.eamService.changeEmail(user.userId, textOf(values['email'])),
            'Email address changed',
            'Change',
        );
    }

    deleteUser(user: User): void {
        this.confirmThen(
            {title: 'Delete user', message: `Delete ${user.userId}? This cannot be undone.`},
            this.eamService.deleteUser(user.userId),
            'User deleted',
        );
    }

}
