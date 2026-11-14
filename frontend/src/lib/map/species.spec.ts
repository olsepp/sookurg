import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { GeoFeature } from '../chat/types';
import { darken, formatHectares, legendRows, speciesGroup, withAlpha } from './species';

/** The forest register's species code list, as saved for the backend tests. */
const KL_PUULIIK = JSON.parse(
	readFileSync(
		new URL('../../../../backend/tests/fixtures/metsaregister/kl_puuliik.json', import.meta.url),
		'utf-8'
	)
) as { features: { properties: { kood: string; kirjeldus: string } }[] };

function stand(code: string | null, area: number | null): GeoFeature {
	return {
		type: 'Feature',
		geometry: null,
		properties: { stand: 'x', main_species_code: code, main_species: null, area_ha: area }
	};
}

describe('speciesGroup', () => {
	it('puts every code of the register list in a known group', () => {
		const codes = KL_PUULIIK.features.map((f) => f.properties.kood);
		expect(codes.length).toBeGreaterThan(20);
		for (const code of codes) {
			expect(speciesGroup(code).id, code).not.toBe('unknown');
		}
	});

	it('groups the main species', () => {
		expect(speciesGroup('MA').label).toBe('mänd');
		expect(speciesGroup('KU').label).toBe('kuusk');
		expect(speciesGroup('KS').label).toBe('kask');
		expect(speciesGroup('HB').label).toBe('haab');
		expect(speciesGroup('LM').label).toBe('sanglepp');
		expect(speciesGroup('LV').label).toBe('hall lepp');
		expect(speciesGroup('LH').id).toBe('otherConifer');
		expect(speciesGroup('KD').id).toBe('otherConifer');
		expect(speciesGroup('TA').id).toBe('otherBroadleaf');
		expect(speciesGroup('PA').id).toBe('otherBroadleaf');
	});

	it('makes null, empty and unknown codes "teadmata"', () => {
		for (const code of [null, undefined, '', 'XX', 'ma']) {
			expect(speciesGroup(code)).toMatchObject({ id: 'unknown', label: 'teadmata' });
		}
	});
});

describe('legendRows', () => {
	it('sums the areas by group, largest first, in Estonian format', () => {
		const rows = legendRows([
			stand('KS', 1.5),
			stand('MA', 300.25),
			stand('KS', 2.5),
			stand('MA', 205.3),
			stand('TA', 0.4),
			stand('PN', 0.35)
		]);
		expect(rows.map((r) => [r.group.label, r.area])).toEqual([
			['mänd', '505,55 ha'],
			['kask', '4,00 ha'],
			['muu lehtpuu', '0,75 ha']
		]);
		expect(rows[0].areaHa).toBe(505.55);
	});

	it('lists unknown species and stands without an area', () => {
		const rows = legendRows([stand(null, 0.8), stand('KU', null)]);
		expect(rows.map((r) => [r.group.id, r.area])).toEqual([
			['unknown', '0,80 ha'],
			['spruce', '0,00 ha']
		]);
	});

	it('is empty without stands', () => {
		expect(legendRows([])).toEqual([]);
	});
});

describe('colour helpers', () => {
	it('formats hectares with a decimal comma', () => {
		expect(formatHectares(1.1)).toBe('1,10 ha');
	});

	it('adds alpha and darkens', () => {
		expect(withAlpha('#e08a2c', 0.45)).toBe('rgba(224, 138, 44, 0.45)');
		expect(darken('#e08a2c', 0.5)).toBe('#704516');
	});
});
