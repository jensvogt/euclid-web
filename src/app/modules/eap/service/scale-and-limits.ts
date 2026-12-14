import {concat, last, Observable, throwError} from 'rxjs';
import type {Application} from 'euclid-ndk';

import {FieldValue, ResourceField} from '../../../shared/resource-add/resource-add.component';
import {EapService, MIN_CPU_LIMIT, MIN_MEMORY_LIMIT_MB, NO_LIMIT} from './eap.service';

/**
 * How much of an application euclid runs, and how much of a machine each instance of it may have.
 *
 * Here rather than in either page because both ask for it - the list from a row's menu, the details page
 * from its Properties - and the four fields only make sense together: a floor is admitted against the
 * memory limit, so a dialog offering one without the other can be refused for a number it did not show.
 */

/** The dialog's four fields, filled with what the application is set to now. */
export function scaleAndLimitFields(application: Application): ResourceField[] {
    return [
        {
            name: 'minInstances',
            label: 'Min instances',
            type: 'number',
            required: true,
            value: application.minInstances,
            hint: 'The floor the manager keeps. At least 1 - stopping it is how one is taken out of service.',
        },
        {
            name: 'maxInstances',
            label: 'Max instances',
            type: 'number',
            required: true,
            value: application.maxInstances,
            hint: "The autoscaler's room to grow. The same number as the floor pins the pool at that size.",
        },
        {
            name: 'memoryLimitMb',
            label: 'Memory per instance (MiB)',
            type: 'number',
            value: application.memoryLimitMb,
            hint: `${NO_LIMIT} is no limit, otherwise at least ${MIN_MEMORY_LIMIT_MB} MiB. Admitted against`
                + " the account's nodes as it is set, so a promise the fleet could not keep is refused here."
                + ' Held only on a node whose worker has cgroup delegation; anywhere else the instance'
                + ' runs unlimited and says so in its log.',
        },
        {
            name: 'cpuLimit',
            label: 'CPUs per instance',
            type: 'number',
            step: MIN_CPU_LIMIT,
            value: application.cpuLimit,
            hint: `1.5 is a CPU and a half. ${NO_LIMIT} is no limit, otherwise at least ${MIN_CPU_LIMIT}.`
                + ' An instance over its CPU limit is throttled until the next period, never stopped -'
                + ' unlike memory, where the kernel kills it.',
        },
    ];
}

/**
 * Sends what the dialog actually changed, and only that.
 *
 * Two actions rather than one, because euclid has two and `update-application` - which could write all
 * four fields - stamps the modification date, and the manager restarts a pool whose application changed
 * under it. Asking for capacity is the last moment to want every instance cycled.
 *
 * A field left as it was is left out of the call, which is what the server reads as "leave it alone".
 * The limits go first for two reasons: a raised floor is admitted against the memory limit, so the limit
 * has to be the new one by then, and a refusal then arrives before anything has been changed.
 *
 * `last` because the two calls are one action to whoever asked for it - without it the snackbar and the
 * reload would fire once per call.
 */
export function applyScaleAndLimits(
    eapService: EapService,
    application: Application,
    values: Record<string, FieldValue>,
): Observable<unknown> {

    const scale: {minInstances?: number; maxInstances?: number} = {};
    if (Number(values['minInstances']) !== application.minInstances) {
        scale.minInstances = Number(values['minInstances']);
    }
    if (Number(values['maxInstances']) !== application.maxInstances) {
        scale.maxInstances = Number(values['maxInstances']);
    }

    const limits: {memoryLimitMb?: number; cpuLimit?: number} = {};
    if (Number(values['memoryLimitMb']) !== application.memoryLimitMb) {
        limits.memoryLimitMb = Number(values['memoryLimitMb']);
    }
    if (Number(values['cpuLimit']) !== application.cpuLimit) {
        limits.cpuLimit = Number(values['cpuLimit']);
    }

    const calls: Observable<unknown>[] = [];
    if (Object.keys(limits).length > 0) {
        calls.push(eapService.setApplicationLimits(application.applicationId, limits));
    }
    if (Object.keys(scale).length > 0) {
        calls.push(eapService.scaleApplication(application.applicationId, scale));
    }
    if (calls.length === 0) {
        return throwError(() => new Error('Nothing was changed, so nothing was sent.'));
    }
    return concat(...calls).pipe(last());
}

/** What an application's limits amount to, as a value: a ceiling or the absence of one. */
export function limitsText(application: Application): string {
    const memory = application.memoryLimitMb === NO_LIMIT ? 'no memory limit' : `${application.memoryLimitMb} MiB`;
    const cpu = application.cpuLimit === NO_LIMIT ? 'no CPU limit' : `${application.cpuLimit} CPU`;
    return `${memory} / ${cpu}`;
}
