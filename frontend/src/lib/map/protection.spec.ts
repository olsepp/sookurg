import { describe, expect, it } from 'vitest';
import {
	anyOverlaps,
	legendBorder,
	PROTECTION_KINDS,
	PROTECTION_STYLES,
	protectionLegend,
	protectionZIndex,
	splitProtection,
	type ProtectionCollection,
	type ProtectionFeature,
	type ProtectionKind
} from './protection';

function feature(kind: ProtectionKind, label: string, relation = 'nearby'): ProtectionFeature {
	return {
		type: 'Feature',
		geometry: { type: kind === 'object' ? 'Point' : 'Polygon', coordinates: [] },
		properties: {
			kind,
			label,
			name: label,
			relation: relation as ProtectionFeature['properties']['relation'],
			distance_m: 0,
			overlap_pct: 0
		}
	};
}

function point(): ProtectionFeature['geometry'] {
	return { type: 'Point', coordinates: [27.09, 59.05] };
}

function polygon(): ProtectionFeature['geometry'] {
	return { type: 'Polygon', coordinates: [] };
}

function collection(...features: ProtectionFeature[]): ProtectionCollection {
	return { type: 'FeatureCollection', features };
}

describe('protectionLegend', () => {
	it('has one row per kind present, kaitseala types sharing one, in the order of §5.1', () => {
		const rows = protectionLegend([
			feature('natura_birds', 'Natura 2000 linnuala'),
			feature('protected_area', 'looduskaitseala'),
			feature('key_habitat', 'vääriselupaik'),
			feature('protected_area', 'kaitsealune park'),
			feature('strict_zone', 'sihtkaitsevöönd'),
			feature('conservation_area', 'hoiuala'),
			feature('key_habitat', 'vääriselupaik'),
			feature('object', 'rändrahn'),
			feature('protected_area', 'maastikukaitseala')
		]);
		expect(rows.map((row) => row.label)).toEqual([
			'Kaitstav üksikobjekt',
			'Vääriselupaik',
			'Sihtkaitsevöönd',
			'Kaitseala',
			'Hoiuala',
			'Natura 2000 linnuala'
		]);
		expect(rows[3].style).toBe(PROTECTION_STYLES.protected_area);
	});

	it('puts the species sites and compensation zones after the key habitats (spec 09)', () => {
		const rows = protectionLegend([
			feature('strict_zone', 'sihtkaitsevöönd'),
			feature('compensation_zone', 'sihtkaitsevöönd'),
			feature('species_site', 'väike-kärbsenäpp'),
			feature('species_site', 'harilik kopsusamblik'),
			feature('key_habitat', 'vääriselupaik'),
			feature('object', 'rändrahn')
		]);
		expect(rows.map((row) => row.label)).toEqual([
			'Kaitstav üksikobjekt',
			'Vääriselupaik',
			'Kaitsealuse liigi leiukoht (III)',
			'Metsatoetuse vöönd',
			'Sihtkaitsevöönd'
		]);
		expect(rows[2].style).toBe(PROTECTION_STYLES.species_site);
	});

	it('is empty for no features', () => {
		expect(protectionLegend([])).toEqual([]);
	});
});

describe('protection styles', () => {
	it('has a style for every kind, with light fills and none of the reserved colours', () => {
		const reserved = ['#1d4ed8', '#c026d3', '#dc2626']; // matches, measuring, highlight
		for (const kind of PROTECTION_KINDS) {
			const style = PROTECTION_STYLES[kind];
			expect(style.color, kind).toMatch(/^#[0-9a-f]{6}$/);
			expect(reserved, kind).not.toContain(style.color);
			if (!style.marker) expect(style.fill, kind).toBeLessThanOrEqual(0.35);
		}
		expect(PROTECTION_STYLES.object.marker).toBe('square');
		expect(PROTECTION_STYLES.species_site.marker).toBe('circle');
	});

	it('draws the legend swatches like the outlines', () => {
		expect(legendBorder(PROTECTION_STYLES.protected_area)).toBe('solid');
		expect(legendBorder(PROTECTION_STYLES.conservation_area)).toBe('dashed');
		expect(legendBorder(PROTECTION_STYLES.natura_habitats)).toBe('dotted');
		expect(legendBorder(PROTECTION_STYLES.species_site)).toBe('dashed');
		expect(legendBorder(PROTECTION_STYLES.compensation_zone)).toBe('dashed');
	});

	it('draws the larger kinds below the smaller ones', () => {
		expect(protectionZIndex('key_habitat')).toBeGreaterThan(protectionZIndex('strict_zone'));
		expect(protectionZIndex('strict_zone')).toBeGreaterThan(protectionZIndex('protected_area'));
		expect(protectionZIndex('protected_area')).toBeGreaterThan(protectionZIndex('natura_birds'));
	});
});

describe('splitProtection', () => {
	it('puts the objects in their own layer and the rest with the areas', () => {
		const object = feature('object', 'rändrahn');
		const zone = feature('object_zone', 'üksikobjekti kaitsetsoon');
		const area = feature('protected_area', 'looduskaitseala');
		const { areas, objects } = splitProtection(collection(zone, object, area));
		expect(areas.features).toEqual([zone, area]);
		expect(objects.features).toEqual([object]);
	});

	it('puts every point in the objects layer, a species site too (spec 09 §7.2)', () => {
		const nest = { ...feature('species_site', 'valge-toonekurg'), geometry: point() };
		const site = feature('species_site', 'väike-kärbsenäpp');
		const zone = feature('compensation_zone', 'sihtkaitsevöönd');
		const pines = { ...feature('object', 'puuderühm'), geometry: polygon() };
		const { areas, objects } = splitProtection(collection(site, nest, zone, pines));
		expect(areas.features).toEqual([site, zone]);
		expect(objects.features).toEqual([nest, pines]);
	});

	it('gives two empty layers without protection', () => {
		const { areas, objects } = splitProtection(null);
		expect(areas.features).toEqual([]);
		expect(objects.features).toEqual([]);
	});
});

describe('anyOverlaps', () => {
	it('is true only with a feature that reaches into the land', () => {
		expect(anyOverlaps(collection(feature('key_habitat', 'v', 'overlaps')))).toBe(true);
		expect(anyOverlaps(collection(feature('key_habitat', 'v', 'borders')))).toBe(false);
		expect(anyOverlaps(collection())).toBe(false);
	});

	it('is true with only a species site or a compensation zone on the land (ANELI)', () => {
		const near = feature('natura_habitats', 'Natura 2000 loodusala', 'nearby');
		expect(anyOverlaps(collection(near, feature('species_site', 'v', 'overlaps')))).toBe(true);
		expect(anyOverlaps(collection(near, feature('compensation_zone', 's', 'overlaps')))).toBe(true);
		expect(anyOverlaps(collection(near, feature('species_site', 'v', 'nearby')))).toBe(false);
	});
});
