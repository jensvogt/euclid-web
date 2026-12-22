import {inject} from '@angular/core';
import {Actions, createEffect, ofType} from '@ngrx/effects';
import {createAction, createFeatureSelector, createReducer, createSelector, on, props} from '@ngrx/store';
import {catchError, forkJoin, map, of, switchMap} from 'rxjs';
import type {EsmObject, ObjectVersions, Variant} from 'euclid-ndk';

import {EsmService} from '../../service/esm.service';

/**
 * One object, as the details page shows it: what it is, and what has been hung off it.
 *
 * Written out rather than built by {@link import("../../../../shared/list/list-feature.js").createListFeature},
 * for the reason the bucket details slice is - there is one thing here rather than a page of them - and
 * with two additions: an object's attributes and its versions are each a second question to the server,
 * so they are fields of their own rather than something read off the object.
 *
 * `versions` is null until the first answer and stays null when the key has none to show - which is also
 * what a refused version listing leaves behind, since the only thing that listing feeds is a tab, and a
 * tab that is not there needs no explanation of why.
 */
export interface EsmObjectDetailsState {
    object: EsmObject | null;
    attributes: Record<string, Variant>;
    versions: ObjectVersions | null;
    loading: boolean;
    error: string | null;
}

export const esmObjectDetailsFeatureKey = 'esm-object-details';

export const esmObjectDetailsActions = {
    load: createAction(`[${esmObjectDetailsFeatureKey}] Load`, props<{bucketErn: string; key: string}>()),
    loadSuccess: createAction(
        `[${esmObjectDetailsFeatureKey}] Load success`,
        props<{object: EsmObject; attributes: Record<string, Variant>; versions: ObjectVersions | null}>(),
    ),
    loadFailure: createAction(`[${esmObjectDetailsFeatureKey}] Load failure`, props<{error: string}>()),
};

const initialState: EsmObjectDetailsState = {
    object: null,
    attributes: {},
    versions: null,
    loading: false,
    error: null,
};

export const esmObjectDetailsReducer = createReducer(
    initialState,

    // What is held is dropped when a different object is being asked for: the page would otherwise show
    // the object it was last about, or why that one could not be read, under the new one's heading.
    on(esmObjectDetailsActions.load, (state: EsmObjectDetailsState, {bucketErn, key}): EsmObjectDetailsState => {
        const same = state.object?.bucketErn === bucketErn && state.object?.key === key;
        return {
            object: same ? state.object : null,
            attributes: same ? state.attributes : {},
            versions: same ? state.versions : null,
            error: same ? state.error : null,
            loading: true,
        };
    }),
    on(esmObjectDetailsActions.loadSuccess, (state: EsmObjectDetailsState, {object, attributes, versions}): EsmObjectDetailsState => ({
        ...state,
        object: object,
        attributes: attributes,
        versions: versions,
        loading: false,
        error: null,
    })),
    // What was read a moment ago is left in place on a failure, as the list slices do it: a reload that
    // fails should show the last good answer next to the error rather than an empty page.
    on(esmObjectDetailsActions.loadFailure, (state: EsmObjectDetailsState, {error}): EsmObjectDetailsState => ({
        ...state,
        loading: false,
        error: error,
    })),
);

const selectFeature = createFeatureSelector<EsmObjectDetailsState>(esmObjectDetailsFeatureKey);

export const esmObjectDetailsSelectors = {
    selectObject: createSelector(selectFeature, state => state?.object ?? null),
    selectAttributes: createSelector(selectFeature, state => state?.attributes ?? {}),
    selectVersions: createSelector(selectFeature, state => state?.versions ?? null),
    selectLoading: createSelector(selectFeature, state => state?.loading ?? false),
    selectError: createSelector(selectFeature, state => state?.error ?? null),
};

/**
 * Loading one object, its attributes and its versions.
 *
 * The object first and the other two after it, because the attributes are asked for by the object's ERN
 * and the listing is what says what that is; the two that follow go together, since neither waits on the
 * other. `switchMap` throughout: after a rename the answer to the key the page has left is of no interest,
 * and neither is anything hanging off it.
 *
 * The version listing is allowed to fail on its own. It feeds one tab, which a key without versions does
 * not get either, so a server that refuses it should cost that tab and not the page - the alternative is
 * an object nobody can look at because the history beside it could not be read.
 */
export const loadObject$ = createEffect(
    () => {
        const actions$ = inject(Actions);
        const service = inject(EsmService);
        return actions$.pipe(
            ofType(esmObjectDetailsActions.load),
            switchMap(({bucketErn, key}) => service.getObject(bucketErn, key).pipe(
                switchMap((object: EsmObject) => forkJoin({
                    attributes: service.listObjectAttributes(object.ern),
                    versions: service.listObjectVersions(object.bucketErn, object.key).pipe(
                        catchError(() => of(null)),
                    ),
                }).pipe(
                    map(({attributes, versions}) =>
                        esmObjectDetailsActions.loadSuccess({object, attributes, versions})),
                )),
                catchError((error: Error) => of(esmObjectDetailsActions.loadFailure({error: error.message}))),
            )),
        );
    },
    {functional: true},
);
