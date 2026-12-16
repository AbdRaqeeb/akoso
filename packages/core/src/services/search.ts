/** Search service (T34): delegates to the FTS repository with caller-supplied visibility. */

import type { SearchOptions, SearchRepository, SearchResults, SearchService } from '../types/search';

export function newSearchService(search: Pick<SearchRepository, 'search'>): SearchService {
    function run(query: string, options: SearchOptions): SearchResults {
        return search.search(query, options);
    }
    return { search: run };
}
