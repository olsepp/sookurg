import type { GeoFeature } from '../chat/types';

/**
 * Stand colours by main species group: the one place that defines them, for the map style
 * and the legend. Keep in step with spec 05 §4. The fill colours must stay clearly apart from
 * the red highlight.
 */
export type SpeciesGroupId =
	| 'pine'
	| 'spruce'
	| 'birch'
	| 'aspen'
	| 'blackAlder'
	| 'greyAlder'
	| 'otherConifer'
	| 'otherBroadleaf'
	| 'unknown';

export interface SpeciesGroup {
	id: SpeciesGroupId;
	/** The legend label, in Estonian. */
	label: string;
	/** Fill colour, `#rrggbb`; drawn semi-transparent on the map. */
	color: string;
}

/** In legend tie order (the legend sorts by area). */
export const SPECIES_GROUPS: readonly SpeciesGroup[] = [
	{ id: 'pine', label: 'mänd', color: '#e08a2c' },
	{ id: 'spruce', label: 'kuusk', color: '#1f6f43' },
	{ id: 'birch', label: 'kask', color: '#9bc53d' },
	{ id: 'aspen', label: 'haab', color: '#4fa3c7' },
	{ id: 'blackAlder', label: 'sanglepp', color: '#7b5ea7' },
	{ id: 'greyAlder', label: 'hall lepp', color: '#c3a6e0' },
	{ id: 'otherConifer', label: 'muu okaspuu', color: '#5b7f2a' },
	{ id: 'otherBroadleaf', label: 'muu lehtpuu', color: '#b8a98c' },
	{ id: 'unknown', label: 'teadmata', color: '#d6d3d1' }
];

const GROUPS_BY_ID = new Map(SPECIES_GROUPS.map((group) => [group.id, group]));

const NAMED: Record<string, SpeciesGroupId> = {
	MA: 'pine',
	KU: 'spruce',
	KS: 'birch',
	HB: 'aspen',
	LM: 'blackAlder',
	LV: 'greyAlder',
	// Fir, larch, Siberian pine, Douglas fir, other conifers, yew, juniper.
	NU: 'otherConifer',
	LH: 'otherConifer',
	SD: 'otherConifer',
	TS: 'otherConifer',
	TO: 'otherConifer',
	JP: 'otherConifer',
	KD: 'otherConifer'
};

/** The other codes of the forest register's species list (`kl_puuliik`): all broadleaves. */
const OTHER_BROADLEAVES = new Set([
	'TA', // tamm
	'SA', // saar
	'VA', // vaher
	'JA', // jalakas
	'PN', // pärn
	'PP', // pappel
	'RE', // remmelgas
	'TM', // toomingas
	'PI', // pihlakas
	'KP', // kõnnapuu
	'TL', // teised lehtpuuliigid
	'SP', // sarapuu
	'PK', // paakspuu
	'TY', // türnpuu
	'KL', // kuslapuu
	'TP', // teised põõsaliigid
	'PA' // paju
]);

/** The group of a main species code; `null` or a code the list doesn't know is `unknown`. */
export function speciesGroup(code: string | null | undefined): SpeciesGroup {
	let id: SpeciesGroupId = 'unknown';
	if (code && NAMED[code]) id = NAMED[code];
	else if (code && OTHER_BROADLEAVES.has(code)) id = 'otherBroadleaf';
	return GROUPS_BY_ID.get(id)!;
}

const HECTARES = new Intl.NumberFormat('et-EE', {
	minimumFractionDigits: 2,
	maximumFractionDigits: 2
});

/** `505.55` -> `"505,55 ha"` (Estonian: decimal comma). */
export function formatHectares(value: number): string {
	return `${HECTARES.format(value)} ha`;
}

export interface LegendRow {
	group: SpeciesGroup;
	areaHa: number;
	/** E.g. "505,55 ha". */
	area: string;
}

/**
 * The legend: the groups present in these stands, largest total area first (ties in
 * `SPECIES_GROUPS` order). Areas are summed from the features' `area_ha`; a stand without an
 * area still puts its group in the legend.
 */
export function legendRows(features: readonly GeoFeature[]): LegendRow[] {
	const totals = new Map<SpeciesGroupId, number>();
	for (const feature of features) {
		const group = speciesGroup(feature.properties?.main_species_code);
		const area = feature.properties?.area_ha;
		totals.set(group.id, (totals.get(group.id) ?? 0) + (typeof area === 'number' ? area : 0));
	}
	return SPECIES_GROUPS.filter((group) => totals.has(group.id))
		.map((group) => {
			const areaHa = Math.round(totals.get(group.id)! * 100) / 100;
			return { group, areaHa, area: formatHectares(areaHa) };
		})
		.sort((a, b) => b.areaHa - a.areaHa);
}

/** A colour with alpha, from `#rrggbb`: `rgba(r, g, b, alpha)`. */
export function withAlpha(hex: string, alpha: number): string {
	const [r, g, b] = rgb(hex);
	return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** The same colour, darker (`factor` 0..1 of the original brightness), as `#rrggbb`. */
export function darken(hex: string, factor: number): string {
	return `#${rgb(hex)
		.map((c) =>
			Math.round(c * factor)
				.toString(16)
				.padStart(2, '0')
		)
		.join('')}`;
}

function rgb(hex: string): [number, number, number] {
	const n = Number.parseInt(hex.slice(1), 16);
	return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
