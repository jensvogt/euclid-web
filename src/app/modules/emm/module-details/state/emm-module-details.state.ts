import {inject} from '@angular/core';
import {Actions, createEffect, ofType} from '@ngrx/effects';
import {createAction, createFeatureSelector, createReducer, createSelector, on, props} from '@ngrx/store';
import {catchError, forkJoin, map, of, switchMap} from 'rxjs';

import {EmmService, ModuleRow, ModuleThreads} from '../../service/emm.service';

/**
 * One module, as the details page shows it: its row, and the thread count only the server knows.
 *
 * Two reads rather than one, because the registry does not hold the second. `list-modules` carries
 * `desiredThreads` - what somebody asked for through `set-threads`, and -1 when nobody has - while a
 * count that comes from `euclid.modules.<name>.threads` appears nowhere in the listing. `get-threads` is
 * the only thing that says which of the three is in force, so the page asks for both and shows what it
 * got: `threads` is null when that second read failed, which an older server does by not knowing the
 * action, and the field then falls back to what the registry says.
 */
export interface EmmModuleDetailsState {
    module: ModuleRow | null;
    threads: ModuleThreads | null;
    loading: boolean;
    error: string | null;
}

export const emmModuleDetailsFeatureKey = 'emm-module-details';

export const emmModuleDetailsActions = {
    load: createAction(`[${emmModuleDetailsFeatureKey}] Load`, props<{name: string}>()),
    loadSuccess: createAction(
        `[${emmModuleDetailsFeatureKey}] Load success`,
        props<{module: ModuleRow; threads: ModuleThreads | null}>(),
    ),
    loadFailure: createAction(`[${emmModuleDetailsFeatureKey}] Load failure`, props<{error: string}>()),
};

const initialState: EmmModuleDetailsState = {
    module: null,
    threads: null,
    loading: false,
    error: null,
};

export const emmModuleDetailsReducer = createReducer(
    initialState,

    // Dropped when a different module is asked for, so the page does not show the last one's instances
    // under the new one's heading.
    on(emmModuleDetailsActions.load, (state: EmmModuleDetailsState, {name}): EmmModuleDetailsState => {
        const same = state.module?.name === name;
        return {
            module: same ? state.module : null,
            threads: same ? state.threads : null,
            error: same ? state.error : null,
            loading: true,
        };
    }),
    on(emmModuleDetailsActions.loadSuccess, (state: EmmModuleDetailsState, {module, threads}): EmmModuleDetailsState => ({
        ...state,
        module: module,
        threads: threads,
        loading: false,
        error: null,
    })),
    // The last good answer stays next to the error, as every other slice does it.
    on(emmModuleDetailsActions.loadFailure, (state: EmmModuleDetailsState, {error}): EmmModuleDetailsState => ({
        ...state,
        loading: false,
        error: error,
    })),
);

const selectFeature = createFeatureSelector<EmmModuleDetailsState>(emmModuleDetailsFeatureKey);

export const emmModuleDetailsSelectors = {
    selectModule: createSelector(selectFeature, state => state?.module ?? null),
    selectThreads: createSelector(selectFeature, state => state?.threads ?? null),
    selectLoading: createSelector(selectFeature, state => state?.loading ?? false),
    selectError: createSelector(selectFeature, state => state?.error ?? null),
};

/**
 * Both reads together, and the thread count is allowed to fail.
 *
 * The registry read is the page: without it there is nothing to show, so its error is the page's. The
 * thread count is one field of it, and `get-threads` is an action an older server does not have - so a
 * refusal there turns into null rather than into an error that hides a module which is perfectly fine.
 *
 * `switchMap`: the answer for a module the page has left is of no interest.
 */
export const loadModule$ = createEffect(
    () => {
        const actions$ = inject(Actions);
        const service = inject(EmmService);
        return actions$.pipe(
            ofType(emmModuleDetailsActions.load),
            switchMap(({name}) => forkJoin({
                module: service.getModule(name),
                threads: service.getThreads(name).pipe(catchError(() => of(null))),
            }).pipe(
                map(({module, threads}) => emmModuleDetailsActions.loadSuccess({module, threads})),
                catchError((error: Error) => of(emmModuleDetailsActions.loadFailure({error: error.message}))),
            )),
        );
    },
    {functional: true},
);
