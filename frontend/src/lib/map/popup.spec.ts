import { describe, expect, it } from 'vitest';
import type { StandComposition, StandSpecies } from './api';
import {
	compositionFooter,
	estonianDate,
	notificationBlocks,
	notificationHeading,
	notificationLines,
	popupStoreys,
	protectionLines,
	protectionRows,
	relationText,
	speciesLine,
	standSummary
} from './popup';
import type { NotificationFeature, NotificationProperties } from './notifications';
import type { ProtectionFeature, ProtectionProperties } from './protection';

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

	it('shows a share of 0 as below 1 %', () => {
		// 22401:003:0169 stand 12: one old black alder among the single trees.
		expect(speciesLine(species({ species: 'sanglepp', share_pct: 0, age: 75, height_m: 20 }))).toBe(
			'sanglepp < 1 % · 75 a · 20 m'
		);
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

	it('calls a stand without storeys ("-") its composition', () => {
		const composition = {
			...SJ286_14,
			storeys: [
				{ storey: '-', composition: '6LM4KS', species: [] },
				{ storey: null, composition: null, species: [] }
			]
		};
		expect(popupStoreys(composition)).toEqual([
			{ heading: 'Koosseis · 6LM4KS', species: [] },
			{ heading: 'Koosseis', species: [] }
		]);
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

// --- Protection popup (spec 08 §8.4) -----------------------------------------------------

function found(
	props: Partial<ProtectionProperties> & Pick<ProtectionProperties, 'kind' | 'label'>
) {
	const feature: ProtectionFeature = {
		type: 'Feature',
		geometry: null,
		properties: {
			name: null,
			relation: 'overlaps',
			distance_m: 0,
			overlap_pct: 0,
			...props
		}
	};
	return feature;
}

const LKA = found({
	kind: 'protected_area',
	label: 'looduskaitseala',
	name: 'Luitemaa looduskaitseala',
	code: 'KLO1000282',
	manager: 'Keskkonnaamet',
	overlap_pct: 99.7
});
const SKV = found({
	kind: 'strict_zone',
	label: 'sihtkaitsevöönd',
	name: 'Luitemaa LKA, Luidete skv.',
	zone: 'hooldatav',
	protected_area: 'Luitemaa looduskaitseala',
	code: 'KLO1000283',
	overlap_pct: 36.4
});
const PV = found({
	kind: 'limited_zone',
	label: 'piiranguvöönd',
	name: 'Luitemaa LKA, Luitemaa pv.',
	protected_area: 'Luitemaa looduskaitseala',
	relation: 'nearby',
	distance_m: 20
});
const VEP = found({
	kind: 'key_habitat',
	label: 'vääriselupaik',
	name: 'VEP nr.152066',
	habitat_type: 'Männikud ja männisegametsad',
	contract: false,
	code: 'VEP152066',
	overlap_pct: 0.4
});
const LOODUSALA = found({
	kind: 'natura_habitats',
	label: 'Natura 2000 loodusala',
	name: 'Luitemaa loodusala',
	code: 'EE0040351',
	overlap_pct: 99.7
});
const HOIUALA = found({
	kind: 'conservation_area',
	label: 'hoiuala',
	name: 'Ahja jõe hoiuala',
	code: 'KLO2000250',
	relation: 'borders'
});
const KIVI = found({
	kind: 'object',
	label: 'rändrahn',
	name: 'Põdra kivi',
	code: 'KLO4000856',
	relation: 'nearby',
	distance_m: 300
});
const KIVI_TSOON = found({
	kind: 'object_zone',
	label: 'üksikobjekti kaitsetsoon',
	name: 'Põdra kivi kaitsetsoon',
	protected_area: 'Põdra kivi',
	zone_width_m: 50,
	relation: 'nearby',
	distance_m: 250
});

const FLYCATCHER = found({
	kind: 'species_site',
	label: 'väike-kärbsenäpp',
	name: 'väike-kärbsenäpp',
	species_latin: 'Ficedula parva',
	taxon: 'linnud',
	observed: '2022-04-19',
	overlap_pct: 21.6
});
const COMPENSATION = found({
	kind: 'compensation_zone',
	label: 'sihtkaitsevöönd',
	name: 'Natura metsatoetus 2026',
	area_type: 'SKV väljaspool Natura',
	in_listed_area: false,
	overlap_pct: 13.1
});

describe('protectionRows', () => {
	it('has a row per kind with its detail line', () => {
		const rows = protectionRows([LKA, SKV, PV, VEP, LOODUSALA, HOIUALA], 'unit');
		expect(rows).toEqual([
			{
				title: 'Vääriselupaik: VEP nr.152066',
				detail:
					'Männikud ja männisegametsad · lepingut pole · VEP152066 · katab 0,4 % katastriüksusest'
			},
			{
				title: 'Sihtkaitsevöönd: Luitemaa LKA, Luidete skv.',
				detail: 'Luitemaa looduskaitseala · hooldatav · KLO1000283 · katab 36,4 % katastriüksusest'
			},
			{
				title: 'Piiranguvöönd: Luitemaa LKA, Luitemaa pv.',
				detail: 'Luitemaa looduskaitseala · 20 m kaugusel'
			},
			{
				title: 'Looduskaitseala: Luitemaa looduskaitseala',
				detail: 'KLO1000282 · katab 99,7 % katastriüksusest'
			},
			{ title: 'Hoiuala: Ahja jõe hoiuala', detail: 'KLO2000250 · piirneb' },
			{
				title: 'Natura 2000 loodusala: Luitemaa loodusala',
				detail: 'EE0040351 · katab 99,7 % katastriüksusest'
			}
		]);
	});

	it("gives an object its zone's width, and the zone its object and width", () => {
		const rows = protectionRows([KIVI_TSOON, KIVI], 'property');
		expect(rows).toEqual([
			{ title: 'Rändrahn: Põdra kivi', detail: 'kaitsetsoon 50 m · KLO4000856 · 300 m kaugusel' },
			{
				title: 'Üksikobjekti kaitsetsoon: Põdra kivi kaitsetsoon',
				detail: 'Põdra kivi · 50 m · 250 m kaugusel'
			}
		]);
		// Only the object under the pointer: the width still comes from the loaded zone.
		expect(protectionRows([KIVI], 'unit', [KIVI, KIVI_TSOON])[0].detail).toBe(
			'kaitsetsoon 50 m · KLO4000856 · 300 m kaugusel'
		);
		expect(protectionRows([KIVI], 'unit')[0].detail).toBe('KLO4000856 · 300 m kaugusel');
	});

	it('orders the rows smallest first, keeping the order within a kind', () => {
		const second = found({ kind: 'protected_area', label: 'kaitsealune park', name: 'Park' });
		const rows = protectionRows([LOODUSALA, LKA, KIVI, second, SKV], 'unit');
		expect(rows.map((row) => row.title.split(':')[0])).toEqual([
			'Rändrahn',
			'Sihtkaitsevöönd',
			'Looduskaitseala',
			'Kaitsealune park',
			'Natura 2000 loodusala'
		]);
	});

	it('describes a species site (spec 09 §7.2)', () => {
		expect(protectionRows([FLYCATCHER], 'unit')).toEqual([
			{
				title: 'Väike-kärbsenäpp',
				detail:
					'Ficedula parva · linnud · III kategooria · vaadeldud 19.04.2022 · katab 21,6 % katastriüksusest'
			}
		]);
		const year = found({ ...FLYCATCHER.properties, observed: '2009' });
		expect(protectionRows([year], 'unit')[0].detail).toBe(
			'Ficedula parva · linnud · III kategooria · vaadeldud 2009 · katab 21,6 % katastriüksusest'
		);
		const bare = { ...FLYCATCHER.properties, relation: 'nearby' as const, distance_m: 430 };
		delete bare.observed;
		delete bare.species_latin;
		const nearby = found({ ...bare, overlap_pct: 0 });
		expect(protectionRows([nearby], 'property')[0].detail).toBe(
			'linnud · III kategooria · 430 m kaugusel'
		);
	});

	it('describes a compensation zone, saying when the public layers lack it', () => {
		expect(protectionRows([COMPENSATION], 'unit')).toEqual([
			{
				title: 'Sihtkaitsevöönd · Natura metsatoetus 2026',
				detail:
					'SKV väljaspool Natura · ei ole avalikel kaitsealade kihtidel · katab 13,1 % katastriüksusest'
			}
		]);
		const listed = found({ ...COMPENSATION.properties, area_type: 'Natura', in_listed_area: true });
		expect(protectionRows([listed], 'property')[0].detail).toBe('Natura · katab 13,1 % kinnistust');
	});

	it('puts species sites and compensation zones after key habitats, before zones', () => {
		const rows = protectionRows([LOODUSALA, SKV, COMPENSATION, FLYCATCHER, VEP, KIVI], 'unit');
		expect(rows.map((row) => row.title)).toEqual([
			'Rändrahn: Põdra kivi',
			'Vääriselupaik: VEP nr.152066',
			'Väike-kärbsenäpp',
			'Sihtkaitsevöönd · Natura metsatoetus 2026',
			'Sihtkaitsevöönd: Luitemaa LKA, Luidete skv.',
			'Natura 2000 loodusala: Luitemaa loodusala'
		]);
	});

	it('shows the label alone for a feature without a name', () => {
		const zone = found({ kind: 'limited_zone', label: 'piiranguvöönd', relation: 'borders' });
		expect(protectionRows([zone], 'unit')).toEqual([{ title: 'Piiranguvöönd', detail: 'piirneb' }]);
	});
});

describe('relationText', () => {
	it('says how much of the unit or the property it covers, with a decimal comma', () => {
		const park = found({ kind: 'protected_area', label: 'kaitsealune park', overlap_pct: 7.1 });
		expect(relationText(park.properties, 'property')).toBe('katab 7,1 % kinnistust');
		expect(relationText({ ...park.properties, overlap_pct: 62 }, 'unit')).toBe(
			'katab 62 % katastriüksusest'
		);
	});

	it('says a point (or less than 0,1 %) lies on the land', () => {
		const tree = found({ kind: 'object', label: 'üksikpuu', overlap_pct: 0 });
		expect(relationText(tree.properties, 'unit')).toBe('asub katastriüksusel');
		expect(relationText(tree.properties, 'property')).toBe('asub kinnistul');
	});

	it('says it borders or how far it is', () => {
		expect(relationText(HOIUALA.properties, 'property')).toBe('piirneb');
		expect(relationText(PV.properties, 'unit')).toBe('20 m kaugusel');
		expect(relationText(KIVI.properties, 'unit')).toBe('300 m kaugusel');
	});
});

describe('protectionLines', () => {
	it('lists the label and name per feature for the stand popup, smallest first', () => {
		expect(protectionLines([LOODUSALA, LKA, SKV, VEP])).toEqual([
			'Vääriselupaik: VEP nr.152066',
			'Sihtkaitsevöönd: Luitemaa LKA, Luidete skv.',
			'Looduskaitseala: Luitemaa looduskaitseala',
			'Natura 2000 loodusala: Luitemaa loodusala'
		]);
	});

	it('lists species sites and compensation zones like the others', () => {
		expect(protectionLines([LOODUSALA, COMPENSATION, FLYCATCHER])).toEqual([
			'Väike-kärbsenäpp',
			'Sihtkaitsevöönd · Natura metsatoetus 2026',
			'Natura 2000 loodusala: Luitemaa loodusala'
		]);
	});
});

describe('estonianDate', () => {
	it('writes a date the Estonian way and keeps a year', () => {
		expect(estonianDate('2022-04-19')).toBe('19.04.2022');
		expect(estonianDate('2009')).toBe('2009');
	});
});

/** A notification as the map endpoints give it: stand 7's clear-cut on 86301:004:0446. */
function notification(overrides: Partial<NotificationProperties> = {}): NotificationFeature {
	return {
		type: 'Feature',
		geometry: null,
		properties: {
			number: '50001248681',
			cadastral_id: '86301:004:0446',
			stand: '7',
			work_type: 'lageraie',
			work_code: 'LR',
			group: 'clear_cut',
			area_ha: 0.58,
			volume_m3: 398,
			decided: '2026-10-13',
			valid_until: '2028-10-12',
			...overrides
		}
	};
}

describe('notificationBlocks', () => {
	it('gives the work type and stand, area and volume, validity and number', () => {
		expect(notificationBlocks([notification()])).toEqual([
			{
				title: 'Lageraie · eraldis 7',
				amount: '0,58 ha · 398 m³',
				validity: 'Kehtib 12.10.2028-ni · otsus 13.10.2026',
				number: 'Teatis nr 50001248681'
			}
		]);
	});

	it('leaves out a missing stand and volume', () => {
		const [block] = notificationBlocks([
			notification({ stand: null, work_type: 'trassiraie', work_code: 'TR', volume_m3: null })
		]);
		expect(block.title).toBe('Trassiraie');
		expect(block.amount).toBe('0,58 ha');
	});

	it('writes large volumes and areas the Estonian way', () => {
		const [block] = notificationBlocks([notification({ area_ha: 12.5, volume_m3: 12345 })]);
		expect(block.amount).toMatch(/^12,50 ha · 12\s345 m³$/);
	});

	it('shows an unknown work type by its code, and copes without dates or number', () => {
		const [block] = notificationBlocks([
			notification({
				work_type: null,
				work_code: 'XX',
				group: 'other',
				valid_until: null,
				number: null,
				area_ha: null,
				volume_m3: null
			})
		]);
		expect(block).toEqual({
			title: 'XX · eraldis 7',
			amount: '',
			validity: 'Otsus 13.10.2026',
			number: ''
		});
	});

	it('lists two at one point, clear-cuts first', () => {
		const blocks = notificationBlocks([
			notification({ number: '50001248942', work_type: 'sanitaarraie', group: 'tending' }),
			notification({ number: '50001248941' })
		]);
		expect(blocks.map((b) => b.title)).toEqual([
			'Lageraie · eraldis 7',
			'Sanitaarraie · eraldis 7'
		]);
	});
});

describe('notificationHeading', () => {
	it('is singular for one, plural for more', () => {
		expect(notificationHeading(1)).toBe('Metsateatis');
		expect(notificationHeading(2)).toBe('Metsateatised');
	});
});

describe('notificationLines', () => {
	it("gives the stand popup's lines", () => {
		expect(
			notificationLines([
				notification({ work_type: 'harvendusraie', group: 'tending', valid_until: '2028-10-13' }),
				notification(),
				notification({ valid_until: null })
			])
		).toEqual([
			'Lageraie, kehtib 12.10.2028-ni',
			'Lageraie',
			'Harvendusraie, kehtib 13.10.2028-ni'
		]);
	});
});
