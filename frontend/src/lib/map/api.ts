import { isFeatureCollection } from '../chat/api';
import type { FeatureCollection, MapOpening, OpenKind } from '../chat/types';
import { requestJson } from '../http';
import type { LonLat } from './measure';
import type { NotificationCollection } from './notifications';
import type { ProtectionCollection } from './protection';

export type FetchStands = (cadastralId: string, signal?: AbortSignal) => Promise<FeatureCollection>;

/** One species row of a storey, as the forest register has it; null = not in the public data. */
export interface StandSpecies {
	species: string | null;
	share_pct: number | null;
	age: number | null;
	height_m: number | null;
	diameter_cm: number | null;
	basal_area_m2_ha: number | null;
	growing_stock_m3_ha: number | null;
	dominant: boolean | null;
}

export interface StandStorey {
	/** E.g. "esimene". */
	storey: string | null;
	/** The composition formula, e.g. "7MA3KU+KS"; null if it can't be built from the data. */
	composition: string | null;
	species: StandSpecies[];
}

/** A stand's composition from GET /api/map/stands/{id}/{stand}. */
export interface StandComposition {
	cadastral_id: string;
	stand: string;
	area_ha: number | null;
	mean_age: number | null;
	/** `YYYY-MM-DD`. */
	inventory_date: string | null;
	storeys: StandStorey[];
}

/** A failed composition request; the message is safe to show (Estonian). */
export class StandRequestError extends Error {}

const STAND_REQUEST_FAILED = 'Koosseisu ei õnnestunud laadida.';

/**
 * One stand's composition, for the map popup (no model call). Throws `StandRequestError` with
 * the backend's Estonian message when there is one; aborting `signal` rejects with an AbortError.
 */
export async function fetchComposition(
	cadastralId: string,
	stand: string,
	signal?: AbortSignal,
	fetchFn: typeof fetch = fetch
): Promise<StandComposition> {
	const url = `/api/map/stands/${encodeURIComponent(cadastralId)}/${encodeURIComponent(stand)}`;
	let response: Response;
	try {
		response = await fetchFn(url, { headers: { Accept: 'application/json' }, signal });
	} catch (error) {
		if (signal?.aborted) throw error;
		throw new StandRequestError(STAND_REQUEST_FAILED);
	}
	const body: unknown = await response.json().catch(() => null);
	if (!response.ok) {
		const detail = (body as { detail?: unknown } | null)?.detail;
		throw new StandRequestError(typeof detail === 'string' ? detail : STAND_REQUEST_FAILED);
	}
	if (!Array.isArray((body as { storeys?: unknown } | null)?.storeys)) {
		throw new StandRequestError(STAND_REQUEST_FAILED);
	}
	return body as StandComposition;
}

/**
 * The stand polygons of a parcel, for the "Eraldised" checkbox (no model call). A parcel
 * without stands gives an empty FeatureCollection. Throws when the request fails or the answer
 * isn't a FeatureCollection; aborting `signal` rejects with an AbortError.
 */
export function fetchStands(
	cadastralId: string,
	signal?: AbortSignal,
	fetchFn: typeof fetch = fetch
): Promise<FeatureCollection> {
	return fetchLayer(`/api/map/stands/${encodeURIComponent(cadastralId)}`, signal, fetchFn);
}

/**
 * The stand polygons of every unit of the property `cadastralId` belongs to, each with its
 * `cadastral_id` (spec 07 §8.2). Same answers and errors as `fetchStands`.
 */
export function fetchPropertyStands(
	cadastralId: string,
	signal?: AbortSignal,
	fetchFn: typeof fetch = fetch
): Promise<FeatureCollection> {
	const url = `/api/map/property-stands/${encodeURIComponent(cadastralId)}`;
	return fetchLayer(url, signal, fetchFn);
}

export type FetchProtection = (
	cadastralId: string,
	signal?: AbortSignal
) => Promise<ProtectionCollection>;

/**
 * The protected areas, zones and objects within 500 m of a unit, for the "Looduskaitse" layer
 * (spec 08 §7). Nothing near gives an empty FeatureCollection. Throws when the request fails
 * or the answer isn't a FeatureCollection; aborting `signal` rejects with an AbortError.
 */
export async function fetchProtection(
	cadastralId: string,
	signal?: AbortSignal,
	fetchFn: typeof fetch = fetch
): Promise<ProtectionCollection> {
	const url = `/api/map/protection/${encodeURIComponent(cadastralId)}`;
	return (await fetchLayer(url, signal, fetchFn)) as ProtectionCollection;
}

/**
 * The same for the whole property `cadastralId` belongs to, measured against the property's
 * land (so `relation` and `overlap_pct` can differ from the unit's). Same answers and errors.
 */
export async function fetchPropertyProtection(
	cadastralId: string,
	signal?: AbortSignal,
	fetchFn: typeof fetch = fetch
): Promise<ProtectionCollection> {
	const url = `/api/map/property-protection/${encodeURIComponent(cadastralId)}`;
	return (await fetchLayer(url, signal, fetchFn)) as ProtectionCollection;
}

export type FetchNotifications = (
	cadastralId: string,
	signal?: AbortSignal
) => Promise<NotificationCollection>;

/**
 * The valid forest notifications that reach into a unit, for the "Metsateatised" layer (spec 13
 * §7). None gives an empty FeatureCollection. Throws when the request fails or the answer isn't
 * a FeatureCollection; aborting `signal` rejects with an AbortError.
 */
export async function fetchNotifications(
	cadastralId: string,
	signal?: AbortSignal,
	fetchFn: typeof fetch = fetch
): Promise<NotificationCollection> {
	const url = `/api/map/notifications/${encodeURIComponent(cadastralId)}`;
	return (await fetchLayer(url, signal, fetchFn)) as NotificationCollection;
}

/** The same for the whole property `cadastralId` belongs to. Same answers and errors. */
export async function fetchPropertyNotifications(
	cadastralId: string,
	signal?: AbortSignal,
	fetchFn: typeof fetch = fetch
): Promise<NotificationCollection> {
	const url = `/api/map/property-notifications/${encodeURIComponent(cadastralId)}`;
	return (await fetchLayer(url, signal, fetchFn)) as NotificationCollection;
}

/** A map endpoint's `{cadastral_id, geojson}` answer: its FeatureCollection. */
async function fetchLayer(
	url: string,
	signal: AbortSignal | undefined,
	fetchFn: typeof fetch
): Promise<FeatureCollection> {
	const response = await fetchFn(url, {
		headers: { Accept: 'application/json' },
		signal
	});
	if (!response.ok) throw new Error(`map layer request failed (${response.status})`);
	const body: unknown = await response.json();
	const geojson = (body as { geojson?: unknown } | null)?.geojson;
	if (!isFeatureCollection(geojson)) throw new Error('map layer response has no FeatureCollection');
	return geojson;
}

/** A unit at or near the position, from `GET /api/map/units-near` (spec 15 §5.1). */
export interface NearUnit {
	cadastral_id: string;
	/** The unit's address (name), e.g. "Kõnnu"; null if it has none. */
	address: string | null;
	/** Village and municipality, e.g. "Võiste, Häädemeeste vald"; null if unknown. */
	place: string | null;
	/** The land register's property number; null for a unit without one. */
	property_id: string | null;
	area_ha: number | null;
	/** The position is in the unit. */
	inside: boolean;
	/** From the position to the unit's edge, whole metres; 0 inside. */
	distance_m: number;
}

export interface UnitsNear {
	/** Inside first, then by distance; at most 5, all within 50 m. */
	units: NearUnit[];
	fetched_at: string;
}

/**
 * The units containing `point` or within 50 m of it. Errors are `ApiError`s with the
 * backend's Estonian `detail` (e.g. 422 "Asukoht ei ole Eestis.").
 */
export function fetchUnitsNear(
	[lon, lat]: LonLat,
	signal?: AbortSignal,
	fetchFn: typeof fetch = fetch
): Promise<UnitsNear> {
	// 6 decimals (about 10 cm) is all the backend uses.
	const query = new URLSearchParams({ lon: lon.toFixed(6), lat: lat.toFixed(6) });
	return requestJson(fetchFn, `/api/map/units-near?${query}`, { signal });
}

/**
 * A unit (`unit`) or the whole property containing it (`property`) for the map, without the
 * model and without storing anything (anonymous chats). Errors are `ApiError`s with the
 * backend's `detail` (404 "Katastriüksust ei leitud.", "Katastriüksusel pole kinnistut.").
 */
export function fetchOpenMap(
	kind: OpenKind,
	cadastralId: string,
	fetchFn: typeof fetch = fetch
): Promise<MapOpening> {
	return requestJson(fetchFn, `/api/map/open/${kind}/${encodeURIComponent(cadastralId)}`);
}
