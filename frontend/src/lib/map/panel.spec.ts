import { describe, expect, it } from 'vitest';
import type { FeatureCollection, GeoFeature } from '../chat/types';
import { mapTitle, matchMarkers } from './panel';

function unit(cadastral_id: string, name: string | null): GeoFeature {
	return { type: 'Feature', geometry: null, properties: { cadastral_id, name } };
}

function collection(...features: GeoFeature[]): FeatureCollection {
	return { type: 'FeatureCollection', features };
}

function match(n: number, name: string, ring: number[][], municipality = 'Tõrva vald') {
	return {
		type: 'Feature' as const,
		geometry: { type: 'Polygon', coordinates: [ring] },
		properties: { n, name, municipality, cadastral_id: `0000${n}:001:0001` }
	};
}

describe('mapTitle', () => {
	it('names the unit by its cadastral number', () => {
		expect(mapTitle('unit', 'ky:21401:001:0123', null)).toBe('21401:001:0123');
	});

	it('names a property by its units and counts them', () => {
		const parcel = collection(unit('A', 'Kõnnu'), unit('B', 'Kõnnu'), unit('C', null));
		expect(mapTitle('property', 'kinnistu:641740', parcel)).toBe('Kõnnu · 3 katastriüksust');
		expect(mapTitle('property', 'kinnistu:1', collection(unit('A', 'Kõnnu')))).toBe(
			'Kõnnu · 1 katastriüksus'
		);
		const twoNames = collection(unit('A', 'Mäe'), unit('B', 'Oru'));
		expect(mapTitle('property', 'kinnistu:2', twoNames)).toBe('Mäe / Oru · 2 katastriüksust');
		expect(mapTitle('property', 'kinnistu:3', collection(unit('A', null)))).toBe('1 katastriüksus');
	});

	it('names search matches and has nothing for an empty map', () => {
		expect(mapTitle('search', 'otsing:Kõnnu|', null)).toBe('otsingu vasted');
		expect(mapTitle(null, null, null)).toBeNull();
	});
});

describe('matchMarkers', () => {
	it("puts one marker per match at the centre of its units' extent", () => {
		const matches = collection(
			match(2, 'Kase', [
				[26, 58],
				[27, 58],
				[27, 59]
			]),
			match(1, 'Kõnnu', [
				[24, 57.5],
				[24.2, 57.6]
			]),
			match(1, 'Kõnnu', [
				[24.4, 57.9],
				[24.3, 57.7]
			])
		);
		expect(matchMarkers(matches)).toEqual([
			{ n: 1, label: 'Kõnnu, Tõrva vald', extent: [24, 57.5, 24.4, 57.9], center: [24.2, 57.7] },
			{ n: 2, label: 'Kase, Tõrva vald', extent: [26, 58, 27, 59], center: [26.5, 58.5] }
		]);
	});

	it('reads MultiPolygons and skips features without a number or coordinates', () => {
		const multi = {
			type: 'Feature' as const,
			geometry: {
				type: 'MultiPolygon',
				coordinates: [[[[25, 58]]], [[[26, 59]]]]
			},
			properties: { n: 1, name: null, municipality: 'Kanepi vald' }
		};
		const unnumbered = { ...multi, properties: { name: 'X', municipality: null } };
		const empty = { ...multi, geometry: null, properties: { n: 2, name: 'Y', municipality: null } };
		expect(matchMarkers(collection(multi, unnumbered, empty))).toEqual([
			{ n: 1, label: 'Kanepi vald', extent: [25, 58, 26, 59], center: [25.5, 58.5] }
		]);
		expect(matchMarkers(null)).toEqual([]);
	});
});
