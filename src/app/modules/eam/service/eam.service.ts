import {Injectable} from '@angular/core';
import {map, Observable, tap} from 'rxjs';
import type {Account, AccessKey, Grant, Namespace, RegistrationCode, Role, User, UserGroup} from 'euclid-ndk';

import {EuclidHttpService, ListQuery, listPayload, Page} from '../../../services/euclid-http.service';
import {EuclidSessionService} from '../../../services/euclid-session.service';

export const TARGET = 'eam';

/**
 * EAM - euclid's access management module: users, groups, accounts, namespaces and access keys.
 *
 * Login itself is not here but in {@link EuclidSessionService}, because logging in and being logged in
 * need different things: the login is the one call that carries no credentials, and what it produces is
 * the session every call below is made under.
 *
 * The item types come from euclid-ndk as type-only imports. They are the shapes the server already
 * answers with, so restating them here would only be a second place for them to drift - and `import type`
 * is erased at compile time, so nothing of that Node-only package reaches the bundle.
 */
/**
 * Where a user may work: the accounts, and the one that is theirs.
 *
 * `homeAccountId` is the account their user record belongs to, which is the one to start in - the others
 * are reachable because something was granted to them there.
 */
export interface MyAccounts {
    accounts: Account[];
    homeAccountId: string;
}


/**
 * What `send-registration-code` answers: the address and how long the code is good for, never the code.
 *
 * euclid-ndk's own shape, re-exported so a page takes it from the module service as it takes every other
 * EAM type - `expiresIn` is seconds from when the answer was sent rather than an instant, because it is
 * `euclid.modules.eam.email-verification.code-ttl` rather than a deadline computed per code.
 */
export type {RegistrationCode};

/**
 * Whether this user has still to verify their address, which is what keeps them from logging in.
 *
 * `=== false` rather than `!user.emailVerified`, although euclid-ndk 0.29 declares the field as a plain
 * `boolean`: that type describes what the SDK's own parser produces, and this UI never runs that parser -
 * it reads the server's answer as it arrives. A server older than the field sends nothing, which arrives
 * as `undefined` whatever the type says, and `!undefined` would report every user of such an installation
 * as waiting on a code that nothing is going to ask them for. Absent means verified, exactly as the SDK's
 * fallback and the server's own `kJsonDefaults` have it.
 *
 * Read off a listing or `get-user`, never off what `register` answers with: that response is built field
 * by field and leaves this one out, so it comes back true even for a user created unverified.
 */
export function awaitsVerification(user: User): boolean {
    return user.emailVerified === false;
}

@Injectable({providedIn: 'root'})
export class EamService {

    constructor(private readonly http: EuclidHttpService, private readonly session: EuclidSessionService) {
    }

    // -- users ---------------------------------------------------------------------------------

    listUsers(query: ListQuery): Observable<Page<User>> {
        return this.http.page<User>(TARGET, 'list-users', 'users', listPayload(query, 'userId'));
    }

    /** One user, by their ID. */
    getUser(userId: string): Observable<User> {
        return this.http.call<Record<string, unknown>>(TARGET, 'get-user', {userId: userId}).pipe(
            map((response: Record<string, unknown>) => response['user'] as User),
        );
    }

    /**
     * Creates a user. The account and region default to the session's own, as euclid-ndk's `register` does.
     *
     * `verificationCode` is for an installation that verifies email addresses, and is optional even
     * there: a code is emailed to the user, so an administrator registering somebody rarely has one. The
     * user is then asked for a code on their first login instead - see {@link sendRegistrationCode} for
     * the other way round, which is having the address verified before the user exists.
     *
     * The server refuses a wrong code with 422 and a spent one with 410, and its sentence says which, so
     * nothing here has to tell them apart.
     */
    register(userId: string, password: string, email = '', isAdmin = false, verificationCode = ''): Observable<unknown> {
        const session = this.session.session;
        return this.http.call(TARGET, 'register', {
            userId: userId,
            password: password,
            email: email,
            accountId: session?.accountId ?? '',
            region: session?.region ?? '',
            isAdmin: isAdmin,
            verificationCode: verificationCode,
        });
    }

    /**
     * Emails a verification code for an address that is about to be registered. Administrator only.
     *
     * For having an address verified *before* there is a user: the code this sends is what
     * {@link register} takes, and a user registered with one is never asked for another. Without it the
     * user is asked on their first login, which is the ordinary way round - so this is for registering
     * somebody whose code an administrator can get at.
     *
     * Administrator-only at the server, as registering is: without that it would let anybody have euclid
     * send email to anybody. It is refused for an installation that does not verify addresses at all
     * (400), for a user that already exists (409), for a code sent within `resend-interval` and still
     * good (`VERIFICATION_TOO_SOON`, 429), and when the mail server would not take it
     * (`VERIFICATION_NOT_SENT`, 502) - each with its own sentence, which is what reaches the snackbar.
     */
    sendRegistrationCode(userId: string, email: string): Observable<RegistrationCode> {
        return this.http.call<RegistrationCode>(TARGET, 'send-registration-code', {userId: userId, email: email});
    }

    /**
     * Changes the address euclid writes to for one user. Administrator only.
     *
     * The remedy for an address that was mistyped when the user was registered, which on an installation
     * that verifies addresses is otherwise a dead end: the code goes to an address its owner cannot read,
     * so nobody can finish that first login. Changing it sends the next one's code to the new address.
     *
     * Not a re-verification: a user who has already verified an address stays verified when it is
     * changed, and is not asked for a code again. What the server refuses is the address the user
     * already has (400), one that is not an address at all (400), and one another user holds (409, which
     * names them) - so its sentence is what the snackbar should show.
     */
    changeEmail(userId: string, email: string): Observable<unknown> {
        return this.http.call(TARGET, 'change-email', {userId: userId, email: email});
    }

    deleteUser(userId: string): Observable<unknown> {
        return this.http.call(TARGET, 'delete-user', {userId: userId});
    }

    /**
     * Resets another user's password. Administrator only.
     *
     * No old password, because an administrator is not supposed to know one - being an administrator is
     * the proof instead. Aimed at yourself the server reads it as {@link changeOwnPassword} and refuses
     * it for the old password it did not get, which is why the pages pick between the two rather than
     * offering this for everyone.
     */
    resetPassword(userId: string, newPassword: string): Observable<unknown> {
        return this.http.call(TARGET, 'change-password', {userId: userId, newPassword: newPassword});
    }

    /**
     * Changes this session's own password.
     *
     * The same action, told apart by what it carries: no `userId`, which the server reads as "mine", and
     * an old password - a token alone is not enough, so one left behind cannot be turned into the account
     * itself. The session keeps working, because its token is verified against the server's signing
     * secret rather than against the password.
     */
    changeOwnPassword(oldPassword: string, newPassword: string): Observable<unknown> {
        return this.http.call(TARGET, 'change-password', {
            oldPassword: oldPassword,
            newPassword: newPassword,
        });
    }

    // -- namespace scoping ---------------------------------------------------------------------

    /**
     * Switches the namespace every namespace-scoped call is restricted to.
     *
     * The session is updated only once the server has agreed, because the server is what decides: it checks
     * the namespace against the current account and the caller's grants. An empty string clears the scope,
     * which is the account root rather than "all of them".
     */
    changeNamespace(namespace: string): Observable<unknown> {
        return this.http.call(TARGET, 'change-namespace', {namespace: namespace}).pipe(
            tap(() => this.session.setNamespace(namespace)),
        );
    }

    // -- access keys ---------------------------------------------------------------------------

    /**
     * This user's own access keys, as a page.
     *
     * `list-access-keys` answers with an array and no total - there are a handful per user - so the page a
     * list view needs is made here.
     */
    listAccessKeys(): Observable<Page<AccessKey>> {
        return this.http.all<AccessKey>(TARGET, 'list-access-keys', 'accessKeys').pipe(
            map((items: AccessKey[]) => ({total: items.length, items: items})),
        );
    }

    /** Creates an access key. The secret comes back here and nowhere else - `list-access-keys` never shows it. */
    createAccessKey(): Observable<{accessKeyId?: string; secretAccessKey?: string}> {
        return this.http.call(TARGET, 'create-access-key');
    }

    deleteAccessKey(accessKeyId: string): Observable<unknown> {
        return this.http.call(TARGET, 'delete-access-key', {accessKeyId: accessKeyId});
    }

    // -- user groups ---------------------------------------------------------------------------

    listUserGroups(query: ListQuery): Observable<Page<UserGroup>> {
        return this.http.page<UserGroup>(TARGET, 'list-user-groups', 'userGroups', listPayload(query, 'name'));
    }

    /**
     * One user group, by name.
     *
     * By name rather than by ERN, which `get-user-group` also takes: a details page was reached from a
     * listing that already said which group it meant.
     */
    getUserGroup(name: string): Observable<UserGroup> {
        return this.http.call<Record<string, unknown>>(TARGET, 'get-user-group', {name: name}).pipe(
            map((response: Record<string, unknown>) => response['userGroup'] as UserGroup),
        );
    }

    /** Creates an empty user group. Administrator only. */
    createUserGroup(name: string, description = ''): Observable<unknown> {
        return this.http.call(TARGET, 'create-user-group', {name: name, description: description});
    }

    /** Adds a user to a group. Both are ERNs. */
    addUserToUserGroup(userGroup: string, user: string): Observable<unknown> {
        return this.http.call(TARGET, 'user-group-add-user', {userGroup: userGroup, user: user});
    }

    /** Removes a user from a group. Both are ERNs. */
    removeUserFromUserGroup(userGroup: string, user: string): Observable<unknown> {
        return this.http.call(TARGET, 'user-group-remove-user', {userGroup: userGroup, user: user});
    }

    deleteUserGroup(name: string): Observable<unknown> {
        return this.http.call(TARGET, 'delete-user-group', {name: name});
    }

    // -- accounts ------------------------------------------------------------------------------

    listAccounts(query: ListQuery): Observable<Page<Account>> {
        return this.http.page<Account>(TARGET, 'list-accounts', 'accounts', listPayload(query, 'accountId'));
    }

    /** One account, by its ID. */
    getAccount(accountId: string): Observable<Account> {
        return this.http.call<Record<string, unknown>>(TARGET, 'get-account', {accountId: accountId}).pipe(
            map((response: Record<string, unknown>) => response['account'] as Account),
        );
    }

    /** Creates an account. Administrator only - account creation is platform-level. */
    createAccount(accountId: string, name: string, description = ''): Observable<unknown> {
        return this.http.call(TARGET, 'create-account', {accountId: accountId, name: name, description: description});
    }

    /** Deletes an account. Administrator only, and it must have no namespaces or grants left. */
    deleteAccount(accountId: string): Observable<unknown> {
        return this.http.call(TARGET, 'delete-account', {accountId: accountId});
    }

    // -- namespaces ----------------------------------------------------------------------------

    /**
     * The accounts this user may work in, and which of them is their own.
     *
     * Its own action rather than `list-accounts`, because it answers a different question: not what the
     * installation has, which only an administrator may ask, but where this user can do anything. The
     * server builds it from their home account plus every account one of their grants names - and for an
     * administrator, every account there is.
     *
     * Declared here rather than imported: euclid-ndk does not carry this action yet.
     */
    listMyAccounts(): Observable<MyAccounts> {
        return this.http.call<Record<string, unknown>>(TARGET, 'list-my-accounts', {}).pipe(
            map((response: Record<string, unknown>) => ({
                accounts: Array.isArray(response['accounts']) ? response['accounts'] as Account[] : [],
                homeAccountId: typeof response['homeAccountId'] === 'string' ? response['homeAccountId'] : '',
            })),
        );
    }

    /** One page of an account's namespaces. The session's own account unless another is named. */
    listNamespaces(query: ListQuery, accountId?: string): Observable<Page<Namespace>> {
        const payload = {accountId: accountId ?? this.session.session?.accountId ?? '', ...listPayload(query, 'name')};
        return this.http.page<Namespace>(TARGET, 'list-namespaces', 'namespaces', payload);
    }

    /** Creates a namespace under an account. Requires admin rights on that account. */
    createNamespace(accountId: string, name: string, description = ''): Observable<unknown> {
        return this.http.call(TARGET, 'create-namespace', {accountId: accountId, name: name, description: description});
    }

    /** Deletes a namespace. Requires admin rights on the account, and no grants may remain. */
    deleteNamespace(accountId: string, name: string): Observable<unknown> {
        return this.http.call(TARGET, 'delete-namespace', {accountId: accountId, name: name});
    }

    // -- roles and grants ----------------------------------------------------------------------

    /**
     * The roles of this account, and euclid's own.
     *
     * `includeBuiltin` because the built-ins are computed rather than stored - they stay current with
     * whatever actions the installation has - and a dialog that offers a role to grant wants both kinds.
     */
    listRoles(includeBuiltin = true): Observable<Role[]> {
        return this.http.all<Role>(TARGET, 'list-roles', 'roles', {
            ...listPayload({}, 'name'),
            includeBuiltin: includeBuiltin,
        });
    }

    /**
     * Grants: by principal, by role, or - naming neither - everything granted in an account.
     *
     * The two questions the model exists to answer are "what may they do" and "who can do this"; naming
     * neither answers a third, "what is granted here at all", which is what an account overview wants and
     * what one request per user would otherwise cost.
     *
     * A principal's grants are their *own* and not those of the groups they belong to: the two are
     * different questions, and euclid answers the combined one with `check-permission` rather than here.
     * Whatever shows this had better say so.
     */
    listGrants(options: {principal?: string; role?: string; accountId?: string} = {}): Observable<Grant[]> {
        return this.http.all<Grant>(TARGET, 'list-grants', 'grants', {
            principal: options.principal ?? '',
            role: options.role ?? '',
            accountId: options.accountId ?? '',
        });
    }

    /**
     * Gives a role to a user or a group, scoped.
     *
     * What replaced `grant-namespace-access` in euclid 0.8: access to a namespace is a role granted in
     * it, so one call says what the principal may do as well as where. `principal` is an ERN - the ERN
     * is what says whether it is a user or a group - and `["*"]` in either scope means "all of them".
     */
    grantRole(role: string, principal: string, namespaces: string[], resources: string[]): Observable<unknown> {
        return this.http.call(TARGET, 'grant-role', {
            role: role,
            principal: principal,
            accountId: '',
            namespaces: namespaces,
            resources: resources,
        });
    }

    /**
     * Removes one grant, by its own id.
     *
     * Not by role and principal: the same role may be granted to the same principal twice with different
     * scope, and revoking has to say which.
     */
    revokeRole(grantId: string): Observable<unknown> {
        return this.http.call(TARGET, 'revoke-role', {grantId: grantId});
    }
}
