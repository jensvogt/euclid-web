import {Component, OnDestroy, OnInit, inject, ChangeDetectionStrategy} from '@angular/core';
import {AsyncPipe} from '@angular/common';
import {ActivatedRoute, RouterLink} from '@angular/router';
import {CdkCopyToClipboard} from '@angular/cdk/clipboard';
import {MatIconButton} from '@angular/material/button';
import {MatCard, MatCardContent, MatCardHeader} from '@angular/material/card';
import {MatDivider} from '@angular/material/divider';
import {MatIcon} from '@angular/material/icon';
import {MatMenuModule} from '@angular/material/menu';
import {MatTableModule} from '@angular/material/table';
import {MatTabsModule} from '@angular/material/tabs';
import {MatTooltip} from '@angular/material/tooltip';
import {Store} from '@ngrx/store';
import {interval, Observable, Subscription} from 'rxjs';
import type {Grant, User, UserGroup} from 'euclid-ndk';

import {dateConversion} from '../../../shared/date-utils.component';
import {FooterComponent} from '../../../shared/footer/footer.component';
import {autoReloadPeriod} from '../../../shared/list/euclid-list.component';
import {EuclidResourceComponent} from '../../../shared/resource/euclid-resource.component';
import {EuclidSessionService} from '../../../services/euclid-session.service';
import {EamGrantsComponent} from '../grants/eam-grants.component';
import {changeEmailTitle, emailFields} from '../email/change-email';
import {passwordFields, withMatchingPassword} from '../password/change-password';
import {awaitsVerification, EamService} from '../service/eam.service';
import {eamUserDetailsActions, eamUserDetailsSelectors} from './state/eam-user-details.state';
import {textOf} from '../../../shared/resource-add/resource-add.component';

/**
 * One user: who they are, what they may do, and what they are a member of.
 *
 * The grants are why this page exists. euclid 0.8 took `accountGrants` off the user and made a grant a
 * thing in its own right - a role, given to a principal, scoped to namespaces and resources - which left
 * the user list with nothing to show and no way to change it. This is where that went.
 *
 * What it shows is the user's *own* grants. A user may also be allowed something through a group they
 * are in, which is a different question and one euclid answers with `check-permission` rather than here;
 * the Groups tab is what says where else to look.
 */
@Component({
    selector: 'eam-user-details',
    templateUrl: './eam-user-details.component.html',
    styleUrls: ['../../../shared/resource/details.component.scss'],
    standalone: true,
    changeDetection: ChangeDetectionStrategy.Eager,
    imports: [
        MatCard,
        MatCardHeader,
        MatCardContent,
        MatIconButton,
        MatIcon,
        MatTooltip,
        MatMenuModule,
        MatDivider,
        MatTableModule,
        MatTabsModule,
        EamGrantsComponent,
        CdkCopyToClipboard,
        RouterLink,
        AsyncPipe,
        FooterComponent,
    ],
})
export class EamUserDetailsComponent extends EuclidResourceComponent implements OnInit, OnDestroy {

    user$!: Observable<User | null>;
    grants$!: Observable<Grant[]>;
    groups$!: Observable<UserGroup[]>;
    error$!: Observable<string | null>;

    readonly groupColumns = ['name', 'description', 'actions'];

    /** The user this page is about, by ID - which is what the route carries and what a heading wants. */
    userId = '';

    protected readonly dateConversion = dateConversion;

    /** Whether this user has still to verify their address, which is what keeps them from logging in. */
    protected readonly awaitsVerification = awaitsVerification;

    private readonly store = inject(Store);
    private readonly route = inject(ActivatedRoute);
    private readonly eamService = inject(EamService);
    private readonly session = inject(EuclidSessionService);

    private updateSubscription: Subscription | undefined;

    ngOnInit(): void {
        this.userId = this.route.snapshot.paramMap.get('userId') ?? '';
        this.user$ = this.store.select(eamUserDetailsSelectors.selectUser);
        this.grants$ = this.store.select(eamUserDetailsSelectors.selectGrants);
        this.groups$ = this.store.select(eamUserDetailsSelectors.selectGroups);
        this.error$ = this.store.select(eamUserDetailsSelectors.selectError);
        this.load();
        this.updateSubscription = interval(autoReloadPeriod()).subscribe(() => this.load());
    }

    ngOnDestroy(): void {
        this.updateSubscription?.unsubscribe();
    }

    override load(): void {
        if (!this.userId) {
            return;
        }
        this.lastUpdate = new Date();
        this.store.dispatch(eamUserDetailsActions.load({userId: this.userId}));
    }

    // -- the user ------------------------------------------------------------------------------------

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
     * The remedy for an address mistyped when the user was registered: on an installation that verifies
     * addresses that user cannot finish their first login, because the code goes somewhere they cannot
     * read it, and the next login after this sends one to the new address.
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

    /**
     * Deletes the user and leaves for the list.
     *
     * Reloading afterwards is what every other action here does and the one thing this one must not do:
     * the user this page is about is gone, so reading them back would answer with an error rather than a
     * refresh.
     */
    deleteUser(user: User): void {
        this.confirmThen(
            {title: 'Delete user', message: `Delete ${user.userId}? This cannot be undone.`},
            this.eamService.deleteUser(user.userId),
            'User deleted',
            () => void this.router.navigate(['/eam-user-list']),
        );
    }

    // -- groups --------------------------------------------------------------------------------------

    /** Both sides are ERNs, which is what the server takes - so the dialog asks for one rather than a name. */
    addToGroup(user: User): void {
        this.addThen(
            'Add ' + user.userId + ' to a group',
            [{
                name: 'group',
                label: 'Group ERN',
                required: true,
                hint: 'The ERN, which the user group list can copy.',
            }],
            values => this.eamService.addUserToUserGroup(textOf(values['group']), user.ern),
            'Added to group',
            'Add',
        );
    }

    removeFromGroup(user: User, group: UserGroup): void {
        this.confirmThen(
            {
                title: 'Remove from group',
                message: `Take ${user.userId} out of ${group.name}? Whatever that group was granted goes with it.`,
                confirm: 'Remove',
            },
            this.eamService.removeUserFromUserGroup(group.ern, user.ern),
            'Removed from group',
        );
    }
}
