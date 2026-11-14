import { describe, expect, it } from 'vitest';
import type { StandComposition, StandSpecies } from './api';
import { compositionFooter, popupStoreys, speciesLine, standSummary } from './popup';

function species(overrides: Partial<StandSpecies>): StandSpecies {
	return {
		species: 'mänd',
		share_pct: 70,
		age: 65,
		height_m: 22,
		diameter_cm: null,
		basal_area_m2_ha: null,
		growing_stock_m3_ha: null,
		dominant: true,
		...overrides
	};
}

const SJ286_14: StandComposition = {
	cadastral_id: '21401:001:0123',
	stand: 'SJ286-14',
	area_ha: 1.1,
	mean_age: 98,
	inventory_date: '2012-01-01',
	storeys: [
		{
			storey: 'esimene',
			composition: '7MA3KU',
			species: [species({}), species({ species: 'kuusk', share_pct: 30, height_m: 17.5 })]
		},
		{ storey: 'järelkasvu', composition: null, species: [species({ species: 'kuusk' })] }
	]
};

describe('standSummary', () => {
	it('gives the main species and area', () => {
		expect(standSummary({ stand: 'SJ286-14', main_species: 'mänd', area_ha: 1.1 })).toBe(
			'mänd · 1,10 ha'
		);
	});

	it('leaves out what is missing', () => {
		expect(standSummary({ stand: '4', main_species: null, area_ha: 3.2 })).toBe('3,20 ha');
		expect(standSummary({ stand: '4', main_species: 'kask', area_ha: null })).toBe('kask');
		expect(standSummary({ stand: '4' })).toBe('');
	});
});

describe('speciesLine', () => {
	it('gives share, age and height in Estonian format', () => {
		expect(speciesLine(species({ height_m: 17.5 }))).toBe('mänd 70 % · 65 a · 17,5 m');
	});

	it('leaves out what is not in the public data', () => {
		expect(speciesLine(species({ age: null, height_m: null }))).toBe('mänd 70 %');
		expect(
			speciesLine(species({ species: null, share_pct: null, age: null, height_m: null }))
		).toBe('teadmata');
	});
});

describe('popupStoreys', () => {
	it('names each storey with its formula', () => {
		expect(popupStoreys(SJ286_14)).toEqual([
			{
				heading: 'Esimene rinne · 7MA3KU',
				species: ['mänd 70 % · 65 a · 22 m', 'kuusk 30 % · 65 a · 17,5 m']
			},
			{ heading: 'Järelkasvu rinne', species: ['kuusk 70 % · 65 a · 22 m'] }
		]);
	});

	it('copes with an unnamed storey', () => {
		const composition = {
			...SJ286_14,
			storeys: [{ storey: '-', composition: '10KS', species: [] }]
		};
		expect(popupStoreys(composition)).toEqual([{ heading: 'Rinne · 10KS', species: [] }]);
	});
});

describe('compositionFooter', () => {
	it('gives the mean age and inventory date', () => {
		expect(compositionFooter(SJ286_14)).toBe('Keskmine vanus 98 a · inventeeritud 01.01.2012');
	});

	it('leaves out what is missing', () => {
		expect(compositionFooter({ ...SJ286_14, mean_age: null })).toBe('Inventeeritud 01.01.2012');
		expect(compositionFooter({ ...SJ286_14, mean_age: null, inventory_date: null })).toBe('');
	});
});
