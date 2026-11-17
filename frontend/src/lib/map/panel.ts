/**
 * Pure helpers for the map panel (spec 07 §8.2, §8.3): the header title per scope and the
 * numbered markers of the search matches. Coordinates are EPSG:4326 (`[lon, lat]`).
 */
import type { FeatureCollection, GeoFeature } from '../chat/types';
import type { ScopeKind } from './state.svelte';

/** `[minLon, minLat, maxLon, maxLat]`. */
export type Extent = [number, number, number, number];

/** One search match: its number, label and where it is. */
export interface MatchMarker {
	n: number;
	/** "Kõnnu, Tõrva vald": the name and the municipality, as far as known. */
	label: string;
	/** The extent of all the match's unit outlines. */
	extent: Extent;
	/** The extent's centre, where the numbered marker goes. */
	center: [number, number];
}

/**
 * What follows "Kaart" in the header: the cadastral number (unit), "Kõnnu · 3 katastriüksust"
 * (property; the units' distinct names), "otsingu vasted" (search); null for an empty map.
 */
export function mapTitle(
	kind: ScopeKind | null,
	scope: string | null,
	parcel: FeatureCollection | null
): string | null {
	if (kind === 'unit') return scope!.slice('ky:'.length);
	if (kind === 'search') return 'otsingu vasted';
	if (kind !== 'property') return null;

	const features = parcel?.features ?? [];
	const names = distinct(features.map((f) => f.properties?.name));
	const count = features.length;
	const units = count === 1 ? '1 katastriüksus' : `${count} katastriüksust`;
	if (count === 0) return names.length ? names.join(' / ') : 'kinnistu';
	return names.length ? `${names.join(' / ')} · ${units}` : units;
}

/**
 * One marker per match, in the order of `n`: the features grouped by their `n`, each group's
 * extent and its centre. Features without a number or without coordinates are left out.
 */
export function matchMarkers(matches: FeatureCollection | null): MatchMarker[] {
	const groups = new Map<number, GeoFeature[]>();
	for (const feature of matches?.features ?? []) {
		const n = feature.properties?.n;
		if (typeof n !== 'number') continue;
		groups.set(n, [...(groups.get(n) ?? []), feature]);
	}

	const markers: MatchMarker[] = [];
	for (const [n, features] of groups) {
		const extent = featuresExtent(features);
		if (!extent) continue;
		const [minLon, minLat, maxLon, maxLat] = extent;
		const first = features[0].properties;
		markers.push({
			n,
			label: distinct([first?.name, first?.municipality]).join(', ') || `Vaste ${n}`,
			extent,
			center: [(minLon + maxLon) / 2, (minLat + maxLat) / 2]
		});
	}
	return markers.sort((a, b) => a.n - b.n);
}

function featuresExtent(features: GeoFeature[]): Extent | null {
	const extent: Extent = [Infinity, Infinity, -Infinity, -Infinity];
	for (const feature of features) addPositions(feature.geometry?.coordinates, extent);
	return extent[0] <= extent[2] ? extent : null;
}

/** Grow `extent` by every `[lon, lat]` position in nested GeoJSON coordinates. */
function addPositions(coordinates: unknown, extent: Extent): void {
	if (!Array.isArray(coordinates)) return;
	const [lon, lat] = coordinates;
	if (typeof lon === 'number' && typeof lat === 'number') {
		extent[0] = Math.min(extent[0], lon);
		extent[1] = Math.min(extent[1], lat);
		extent[2] = Math.max(extent[2], lon);
		extent[3] = Math.max(extent[3], lat);
		return;
	}
	for (const inner of coordinates) addPositions(inner, extent);
}

function distinct(values: unknown[]): string[] {
	const strings = values.filter((v): v is string => typeof v === 'string' && v.trim() !== '');
	return [...new Set(strings)];
}
