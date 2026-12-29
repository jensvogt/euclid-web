import {Routes} from '@angular/router';
import {provideEffects} from '@ngrx/effects';
import {provideState} from '@ngrx/store';

import {
    emmModuleDetailsFeatureKey,
    emmModuleDetailsReducer,
    loadModule$,
} from './module-details/state/emm-module-details.state';
import {emmModuleListFeature, loadModules$} from './module-list/state/emm-module-list.state';

export const emmRoutes: Routes = [
    {
        path: '',
        providers: [
            provideState(emmModuleListFeature.featureKey, emmModuleListFeature.reducer),
            provideState(emmModuleDetailsFeatureKey, emmModuleDetailsReducer),
            provideEffects({loadModules$, loadModule$}),
        ],
        children: [
            {
                path: '',
                title: 'EMM Modules',
                loadComponent: () => import('./module-list/emm-module-list.component').then(m => m.EmmModuleListComponent),
            },
            // By name, which is what every EMM action takes. Only the installation's own modules are
            // listed, so this opens one of those - a name the manager runs but does not own answers
            // here too, and the page says what it is instead of pretending it belongs.
            {
                path: 'module/:name',
                title: 'EMM Module',
                loadComponent: () => import('./module-details/emm-module-details.component').then(m => m.EmmModuleDetailsComponent),
            },
        ],
    },
];
