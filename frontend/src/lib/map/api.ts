import { isFeatureCollection } from '../chat/api';
import type { FeatureCollection } from '../chat/types';

export type FetchStands = (cadastralId: string, signal?: AbortSignal) => Promise<FeatureCollection>;

/**
 * The stand polygons of a parcel, for the "Eraldised" checkbox (no model call). A parcel
 * without stands gives an empty FeatureCollection. Throws when the request fails or the answer
 * isn't a FeatureCollection; aborting `signal` rejects with an AbortError.
 */
export async function fetchStands(
	cadastralId: string,
	signal?: AbortSignal,
	fetchFn: typeof fetch = fetch
): Promise<FeatureCollection> {
	const response = await fetchFn(`/api/map/stands/${encodeURIComponent(cadastralId)}`, {
		headers: { Accept: 'application/json' },
		signal
	});
	if (!response.ok) throw new Error(`stands request failed (${response.status})`);
	const body: unknown = await response.json();
	const geojson = (body as { geojson?: unknown } | null)?.geojson;
	if (!isFeatureCollection(geojson)) throw new Error('stands response has no FeatureCollection');
	return geojson;
}
