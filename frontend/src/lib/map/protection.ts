import type { GeoFeature } from '../chat/types';

/**
 * What a protection feature is (spec 08 §5.1, spec 09 §5.1), in the table's order: smallest
 * first.
 */
export const PROTECTION_KINDS = [
	'object',
	'object_zone',
	'key_habitat',
	'species_site',
	'compensation_zone',
	'strict_zone',
	'limited_zone',
	'protected_area',
	'conservation_area',
	'natura_habitats',
	'natura_birds'
] as const;

export type ProtectionKind = (typeof PROTECTION_KINDS)[number];

/**
 * How a feature lies against the scope's land (spec 08 §5.3): reaches more than 5 m into it,
 * touches its edge, or lies within 500 m.
 */
export type ProtectionRelation = 'overlaps' | 'borders' | 'nearby';

/**
 * What a protection feature carries (spec 08 §5.5, spec 09 §7.1). The optional ones are left
 * out, never null, when the data has no value.
 */
export interface ProtectionProperties {
	kind: ProtectionKind;
	/**
	 * The Estonian label, e.g. "looduskaitseala", "sihtkaitsevöönd", "rändrahn"; a species
	 * site's species ("väike-kärbsenäpp"), a compensation zone's zone type.
	 */
	label: string;
	/** A species site: the species; a compensation zone: "Natura metsatoetus 2026". */
	name: string | null;
	relation: ProtectionRelation;
	/** From the land, rounded to 10 m; 0 when they touch or overlap. */
	distance_m: number;
	/** The share of the land it covers, 1 decimal. */
	overlap_pct: number;
	/** `kr_kood`; for Natura sites the EU code (`rah_kood`). */
	code?: string;
	/** `valitseja`, e.g. "Keskkonnaamet". */
	manager?: string;
	/** Strict zones. */
	zone?: 'looduslik' | 'hooldatav';
	/** Zones: their kaitseala's name; object zones: their object's name. */
	protected_area?: string;
	/** Key habitats: whether the register has a valid contract. */
	contract?: boolean;
	/** Key habitats: `veptyyp`, e.g. "Männikud ja männisegametsad". */
	habitat_type?: string;
	/** Object zones: the zone's width. */
	zone_width_m?: number;
	/** Species sites: the Latin name, e.g. "Ficedula parva". */
	species_latin?: string;
	/** Species sites: the taxon group, e.g. "linnud". */
	taxon?: string;
	/** Species sites: when observed, "2022-04-19" or a year alone, "2009". */
	observed?: string;
	/** Compensation zones: `ala_tyyp`, e.g. "SKV väljaspool Natura". */
	area_type?: string;
	/** Compensation zones: whether the public area layers show the zone (spec 09 §5.2). */
	in_listed_area?: boolean;
}

export interface ProtectionFeature {
	type: 'Feature';
	geometry: GeoFeature['geometry'];
	properties: ProtectionProperties;
}

/** The protection layer of one scope, from the map endpoints (spec 08 §7). */
export interface ProtectionCollection {
	type: 'FeatureCollection';
	features: ProtectionFeature[];
}

/** Something reaches into the land, so the layer turns on by itself (spec 08 §8.1). */
export function anyOverlaps(protection: ProtectionCollection): boolean {
	return protection.features.some((feature) => feature.properties?.relation === 'overlaps');
}

/** How a kind is drawn (spec 08 §8.2): the one place that defines it, for the map and legend. */
export interface ProtectionStyle {
	/** Outline colour, `#rrggbb`. */
	color: string;
	/** Outline width in px. */
	width: number;
	/** An OpenLayers line dash (px); none for a solid line. */
	dash?: readonly number[];
	/** Fill opacity, 0..1, in the outline's colour; 0 for none. */
	fill: number;
	/**
	 * Points of the kind are drawn as a small marker: a square (protected objects) or a circle
	 * (species sites); polygons of the kind use the outline and fill.
	 */
	marker?: 'square' | 'circle';
}

/**
 * The starting styles of spec 08 §8.2 and spec 09 §7.2: outline-led with light fills, so the
 * stands and the basemap stay readable, and none of the colours of the search matches (blue),
 * measuring (fuchsia) or the highlight (red). Spec 09's two kinds await a check by eye.
 */
export const PROTECTION_STYLES: Readonly<Record<ProtectionKind, ProtectionStyle>> = {
	object: { color: '#78350f', width: 1.5, fill: 0.6, marker: 'square' },
	object_zone: { color: '#78350f', width: 1, dash: [4, 3], fill: 0 },
	key_habitat: { color: '#14532d', width: 1, fill: 0.35 },
	// Several species share one site: drawn once per species, the same dashes.
	species_site: { color: '#6d28d9', width: 1.5, dash: [3, 3], fill: 0, marker: 'circle' },
	// As the sihtkaitsevöönd, dashed: a zone the public area layers may not have.
	compensation_zone: { color: '#7c2d12', width: 1.5, dash: [8, 4], fill: 0.15 },
	strict_zone: { color: '#7c2d12', width: 1.5, fill: 0.2 },
	limited_zone: { color: '#d97706', width: 1.5, fill: 0.12 },
	protected_area: { color: '#166534', width: 2, fill: 0 },
	conservation_area: { color: '#0f766e', width: 2, dash: [8, 5], fill: 0 },
	// A loodusala and a linnuala often share their area: drawn twice, the same dots.
	natura_habitats: { color: '#6b7a1d', width: 1.5, dash: [1, 4], fill: 0 },
	natura_birds: { color: '#6b7a1d', width: 1.5, dash: [1, 4], fill: 0 }
};

/** The legend's names; one per kind, so every kind of kaitseala shares the row "Kaitseala". */
const LEGEND_LABELS: Readonly<Record<ProtectionKind, string>> = {
	object: 'Kaitstav üksikobjekt',
	object_zone: 'Üksikobjekti kaitsetsoon',
	key_habitat: 'Vääriselupaik',
	species_site: 'Kaitsealuse liigi leiukoht (III)',
	compensation_zone: 'Metsatoetuse vöönd',
	strict_zone: 'Sihtkaitsevöönd',
	limited_zone: 'Piiranguvöönd',
	protected_area: 'Kaitseala',
	conservation_area: 'Hoiuala',
	natura_habitats: 'Natura 2000 loodusala',
	natura_birds: 'Natura 2000 linnuala'
};

export interface ProtectionLegendRow {
	kind: ProtectionKind;
	label: string;
	style: ProtectionStyle;
}

/** One row per kind present, in spec 08 §5.1's order (smallest first). */
export function protectionLegend(features: readonly ProtectionFeature[]): ProtectionLegendRow[] {
	const present = new Set(features.map((feature) => feature.properties?.kind));
	return PROTECTION_KINDS.filter((kind) => present.has(kind)).map((kind) => ({
		kind,
		label: LEGEND_LABELS[kind],
		style: PROTECTION_STYLES[kind]
	}));
}

/**
 * The CSS border of a legend swatch: dots, dashes or a solid line, like the map's outline. Also
 * for the forest notifications' legend.
 */
export function legendBorder(style: { dash?: readonly number[] }): 'dotted' | 'dashed' | 'solid' {
	if (!style.dash) return 'solid';
	return style.dash[0] <= 1 ? 'dotted' : 'dashed';
}

/**
 * The draw order within the areas layer: the larger kinds below, so a key habitat or a zone
 * isn't hidden under its kaitseala's fill. Higher is drawn later (on top).
 */
export function protectionZIndex(kind: ProtectionKind): number {
	const index = PROTECTION_KINDS.indexOf(kind);
	return index < 0 ? 0 : PROTECTION_KINDS.length - index;
}

/**
 * The two map layers' features (spec 08 §8.2, spec 09 §7.2): the protected objects and every
 * point (a species site can be one) go above the unit outlines, everything else (areas, zones,
 * key habitats, species sites) below the stands.
 */
export function splitProtection(protection: ProtectionCollection | null): {
	areas: ProtectionCollection;
	objects: ProtectionCollection;
} {
	const features = protection?.features ?? [];
	return {
		areas: { type: 'FeatureCollection', features: features.filter((f) => !isObject(f)) },
		objects: { type: 'FeatureCollection', features: features.filter(isObject) }
	};
}

function isObject(feature: ProtectionFeature): boolean {
	const type = feature.geometry?.type;
	return feature.properties?.kind === 'object' || type === 'Point' || type === 'MultiPoint';
}

/** The layer's attribution on the map. */
export const PROTECTION_ATTRIBUTION = 'Looduskaitse: Keskkonnaagentuur (EELIS)';
