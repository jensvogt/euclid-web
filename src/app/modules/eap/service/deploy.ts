import {MatSnackBar} from '@angular/material/snack-bar';
import {defer, map, mergeMap, Observable, of, throwError} from 'rxjs';

import {byteConversion} from '../../../shared/byte-utils.component';
import {EsmService} from '../../esm/service/esm.service';
import {DeployRequest} from '../deploy/eap-deploy-dialog.component';
import {EapService} from './eap.service';

/**
 * What the deploy dialog asked for, carried out.
 *
 * Up to four calls in a fixed order, and the order is the whole of it. The bucket's ERN first, because
 * an upload takes one and the dialog asks for a name. Then the build, if one was picked, and a wait for
 * ESM to finish with it - EAP refuses an artifact that is still being written, since the row's checksum
 * is still the old build's. Then the declaration, because `create-application` reads it out of the
 * bucket as part of deploying rather than afterwards. The application last, when everything it names
 * exists.
 *
 * Nothing is undone when a later step fails. A build left in a bucket costs a deployment that is
 * repeated, which is the cheaper failure: deleting an artifact because the create was refused would
 * delete the one an earlier deployment was already using when the key happens to be the same.
 */
export function deployApplication(
    eapService: EapService,
    esmService: EsmService,
    snackBar: MatSnackBar,
    request: DeployRequest,
): Observable<unknown> {

    const create = () => eapService.createApplication(
        request.applicationId,
        request.runtime,
        request.bucket,
        request.artifact,
        {
            version: request.version,
            command: request.command,
            minInstances: request.minInstances,
            maxInstances: request.maxInstances,
            type: request.type,
            schedule: request.schedule,
            user: request.user,
            memoryLimitMb: request.memoryLimitMb,
            cpuLimit: request.cpuLimit,
        },
    );

    // Naming an artifact that is already there needs no ERN, so this is the only path that can be held
    // up by not knowing it - and the bucket is the one thing here an operator has to go and look at the
    // installation to fix.
    if (!request.file && !request.declaration) {
        return create();
    }

    return defer(() => esmService.getBucketErn(request.bucket)).pipe(
        mergeMap(bucketErn => {
            if (!bucketErn) {
                return throwError(() => new Error(
                    `The "${request.bucket}" bucket was not found. Deploy from an artifact already there,`
                    + ' or create the bucket first.'));
            }
            return uploadBuild(esmService, snackBar, bucketErn, request).pipe(
                mergeMap(() => uploadDeclaration(esmService, bucketErn, request)),
                mergeMap(create),
            );
        }),
    );
}

/** The build, under the artifact key, and the wait for ESM to settle it. Nothing when none was picked. */
function uploadBuild(
    esmService: EsmService,
    snackBar: MatSnackBar,
    bucketErn: string,
    request: DeployRequest,
): Observable<unknown> {

    const file = request.file;
    if (!file) {
        return of(null);
    }
    return defer(() => {
        snackBar.open(`Uploading ${file.name} (${byteConversion(file.size)})...`, '', {duration: 0});
        return esmService.uploadFile(bucketErn, request.artifact, file);
    }).pipe(mergeMap(() => esmService.awaitSettled(bucketErn, request.artifact)));
}

/**
 * The declaration, under the key `create-application` reads it by.
 *
 * As text rather than as the file that was picked: what goes into the bucket is the document stamped
 * with the application it belongs to, which is not byte for byte what somebody chose on their disk.
 */
function uploadDeclaration(esmService: EsmService, bucketErn: string, request: DeployRequest): Observable<unknown> {
    if (!request.declaration) {
        return of(null);
    }
    const key = `${request.applicationId}.euclid.json`;
    const document = new Blob([request.declaration], {type: 'application/json'});
    return esmService.putObject(bucketErn, key, document, 'application/json').pipe(
        mergeMap(() => esmService.awaitSettled(bucketErn, key)),
        map(() => null),
    );
}
