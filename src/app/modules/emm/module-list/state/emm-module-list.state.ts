import {inject} from '@angular/core';

import {createListEffect, createListFeature} from '../../../../shared/list/list-feature';
import {EmmService, ModuleRow} from '../../service/emm.service';

/** By name, which is how a registry is read. Searching, sorting and paging are local - see the service. */
export const emmModuleListFeature = createListFeature<ModuleRow>('emm-module-list', {column: 'name', direction: 'asc'});

export const loadModules$ = createListEffect(emmModuleListFeature, () => {
    const service = inject(EmmService);
    return query => service.listModulePage(
        query.prefix,
        query.pageSize,
        query.pageIndex,
        query.sortColumn,
        query.sortDirection,
        query.matchType,
    );
});
