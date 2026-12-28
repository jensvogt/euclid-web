import {inject} from '@angular/core';
import {Actions, createEffect, ofType} from '@ngrx/effects';
import {createAction, createFeatureSelector, createReducer, createSelector, on, props} from '@ngrx/store';
import {catchError, forkJoin, map, of, switchMap} from 'rxjs';
import type {EmailDelivery, Subscription, Topic} from 'euclid-ndk';

import {EnsService} from '../../service/ens.service';

/**
 * One topic, as the details page shows it: what it is, and who is listening.
 *
 * Written out rather than built by {@link import("../../../../shared/list/list-feature.js").createListFeature},
 * for the reason the other detail slices are - there is one thing here rather than a page of them - and
 * with two additions: a topic's subscriptions and the emails they have not sent are each a second
 * question to the server, so they are fields of their own rather than something read off the topic.
 */
export interface EnsTopicDetailsState {
    topic: Topic | null;
    subscriptions: Subscription[];
    emails: EmailDelivery[];
    loading: boolean;
    error: string | null;
}

export const ensTopicDetailsFeatureKey = 'ens-topic-details';

export const ensTopicDetailsActions = {
    load: createAction(`[${ensTopicDetailsFeatureKey}] Load`, props<{ern: string}>()),
    loadSuccess: createAction(
        `[${ensTopicDetailsFeatureKey}] Load success`,
        props<{topic: Topic; subscriptions: Subscription[]; emails: EmailDelivery[]}>(),
    ),
    loadFailure: createAction(`[${ensTopicDetailsFeatureKey}] Load failure`, props<{error: string}>()),
};

const initialState: EnsTopicDetailsState = {
    topic: null,
    subscriptions: [],
    emails: [],
    loading: false,
    error: null,
};

export const ensTopicDetailsReducer = createReducer(
    initialState,

    // What is held is dropped when a different topic is being asked for: the page would otherwise show
    // the topic it was last about, or why that one could not be read, under the new one's heading.
    on(ensTopicDetailsActions.load, (state: EnsTopicDetailsState, {ern}): EnsTopicDetailsState => {
        const same = state.topic?.ern === ern;
        return {
            topic: same ? state.topic : null,
            subscriptions: same ? state.subscriptions : [],
            emails: same ? state.emails : [],
            error: same ? state.error : null,
            loading: true,
        };
    }),
    on(ensTopicDetailsActions.loadSuccess, (state: EnsTopicDetailsState, {topic, subscriptions, emails}): EnsTopicDetailsState => ({
        ...state,
        topic: topic,
        subscriptions: subscriptions,
        emails: emails,
        loading: false,
        error: null,
    })),
    // What was read a moment ago is left in place on a failure, as the list slices do it: a reload that
    // fails should show the last good answer next to the error rather than an empty page.
    on(ensTopicDetailsActions.loadFailure, (state: EnsTopicDetailsState, {error}): EnsTopicDetailsState => ({
        ...state,
        loading: false,
        error: error,
    })),
);

const selectFeature = createFeatureSelector<EnsTopicDetailsState>(ensTopicDetailsFeatureKey);

export const ensTopicDetailsSelectors = {
    selectTopic: createSelector(selectFeature, state => state?.topic ?? null),
    selectSubscriptions: createSelector(selectFeature, state => state?.subscriptions ?? []),
    selectEmails: createSelector(selectFeature, state => state?.emails ?? []),
    selectLoading: createSelector(selectFeature, state => state?.loading ?? false),
    selectError: createSelector(selectFeature, state => state?.error ?? null),
};

/**
 * Loading one topic, its subscriptions and its outbox.
 *
 * Side by side rather than in sequence: all three are asked for by the topic's own ERN, which the route
 * already supplies, so none waits on another. `switchMap` so that the answers for a topic the page has
 * left are dropped rather than arriving after the one it moved to.
 *
 * The outbox is allowed to fail on its own. It feeds one tab, which a topic with no email subscription
 * does not get either, so a server that refuses it should cost that tab and not the page - the
 * alternative is a topic nobody can look at because the emails beside it could not be read.
 */
export const loadTopic$ = createEffect(
    () => {
        const actions$ = inject(Actions);
        const service = inject(EnsService);
        return actions$.pipe(
            ofType(ensTopicDetailsActions.load),
            switchMap(({ern}) => forkJoin({
                topic: service.getTopic(ern),
                subscriptions: service.listSubscriptions(ern),
                emails: service.listEmails(ern).pipe(catchError(() => of([] as EmailDelivery[]))),
            }).pipe(
                map(({topic, subscriptions, emails}) =>
                    ensTopicDetailsActions.loadSuccess({topic, subscriptions, emails})),
                catchError((error: Error) => of(ensTopicDetailsActions.loadFailure({error: error.message}))),
            )),
        );
    },
    {functional: true},
);
