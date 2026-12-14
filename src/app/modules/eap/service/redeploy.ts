import {MatSnackBar} from '@angular/material/snack-bar';
import {defer, mergeMap, Observable} from 'rxjs';
import type {Application} from 'euclid-ndk';

import {byteConversion} from '../../../shared/byte-utils.component';
import {FieldValue, ResourceField} from '../../../shared/resource-add/resource-add.component';
import {bucketNameOf, EsmService} from '../../esm/service/esm.service';
import {EapService} from './eap.service';

/**
 * Pointing an application at a new build of itself.
 *
 * Here rather than in either page because both offer it - the list from a row's menu, the details page
 * from its Properties - and the two had drifted into different dialogs for the same action: one with a
 * file picker and one without, which made a redeploy mean two different things depending on where it
 * was started from. The fields follow euclid-rui's redeploy dialog, down to what the hints say, so that
 * the same decision reads the same way in both clients.
 *
 * One difference from rui, and it is deliberate: the file is optional here. rui can only redeploy a
 * build it uploads, while this dialog is also the way to redeploy an artifact already sitting in the
 * bucket - which is what putting back a version somebody else staged amounts to.
 */

/**
 * What the artifact picker offers, which is every runtime euclid can start something in.
 *
 * A filter rather than a rule: the server takes whatever bytes it is given, and a `*` entry would turn
 * the picker into a file manager. Anything not listed is still reachable - every picker lets a person
 * widen it - so this is a default, not a refusal.
 */
export const ARTIFACT_TYPES = '.jar,.war,.zip,.tar,.tar.gz,.tgz,.py,.js,.mjs,.cjs';

/** The dialog's title, which names the build that is running so it is not redeployed by accident. */
export function redeployTitle(application: Application): string {
    return application.version
        ? `Redeploy ${application.applicationId} (running ${application.version})`
        : `Redeploy ${application.applicationId}`;
}

/** What a redeploy asks for: the build, where it goes, what it is called, and whether to insist. */
export function redeployFields(application: Application): ResourceField[] {
    return [
        {
            name: 'restarts',
            label: 'The running instances are restarted onto this build within a few seconds - which'
                + ' artifact a process runs is decided when it starts. A stopped application stays'
                + ' stopped, and comes up on the new build when it is next started.',
            type: 'note',
        },
        {
            name: 'file',
            label: 'New build',
            type: 'file',
            accept: ARTIFACT_TYPES,
            hint: 'The jar, script or executable to deploy. Uploaded into '
                // An application deployed before buckets were recorded on the definition carries no
                // bucket ERN, and naming the bucket is not worth printing an empty name for.
                + (application.bucketErn
                    ? `${bucketNameOf(application.bucketErn)}, the application's own bucket,`
                    : "the application's own bucket,")
                + ' under the artifact key below. Leave it empty to redeploy an artifact that is'
                + ' already there.',
        },
        {
            name: 'artifact',
            label: 'Artifact key',
            value: application.artifactKey,
            hint: "The object key within the application's bucket. A redeploy under the same key is the"
                + ' ordinary case; change it to deploy under a versioned name, and the application is'
                + ' repointed at it.',
        },
        {
            name: 'version',
            label: 'Version',
            hint: "Read out of the build's file name, or the artifact key, where either has one -"
                + ' `orders-1.4.0.jar` is 1.4.0 - so this can be left empty for a build that carries its'
                + ' version in its name. A native build whose name carries none needs one typed here.'
                + ' Deploying the same version again is fine; what is refused is a build byte for byte'
                + ' identical to the one already deployed, since nothing would change.',
        },
        {
            name: 'force',
            label: 'Deploy even if the build is unchanged',
            type: 'boolean',
            hint: 'For putting a deleted artifact back, or restarting a pool whose host lost its copy -'
                + ' the bytes are the same, and deploying them again is the point.',
        },
    ];
}

/**
 * What the redeploy dialog does with what it was given.
 *
 * The key is the one piece that can be decided here rather than typed: a chosen file goes up under its
 * own name when the field was emptied, because the version is read from the artifact name when none is
 * given and a build called `app-1.5.0.jar` already says which version it is. A key in the dialog wins
 * over both.
 *
 * The wait between the upload and the redeploy is not politeness - EAP refuses an artifact that is
 * still being written, since the checksum on the row is still the old build's. See
 * {@link EsmService.awaitSettled}.
 */
export function deployArtifact(
    eapService: EapService,
    esmService: EsmService,
    snackBar: MatSnackBar,
    application: Application,
    values: Record<string, FieldValue>,
): Observable<unknown> {

    const chosen = values['file'];
    const file = chosen instanceof File ? chosen : null;
    const key = String(values['artifact'] ?? '').trim() || file?.name || application.artifactKey;
    const version = String(values['version'] ?? '').trim();
    const force = values['force'] === true;

    const redeploy = () => eapService.redeployApplication(application.applicationId, key, version, force);
    if (!file) {
        return redeploy();
    }

    // `defer`, so the snackbar is opened when somebody is waiting on the upload rather than when the
    // chain is built. The one that reports the outcome replaces it.
    return defer(() => {
        snackBar.open(`Uploading ${file.name} (${byteConversion(file.size)})...`, '', {duration: 0});
        return esmService.uploadFile(application.bucketErn, key, file);
    }).pipe(
        mergeMap(() => esmService.awaitSettled(application.bucketErn, key)),
        mergeMap(redeploy),
    );
}
