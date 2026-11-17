import type { GeoFeature } from '../chat/types';

/** What a protection feature is (spec 08 §5.1), in the table's order: smallest first. */
export const PROTECTION_KINDS = [
	'object',
	'object_zone',
	'key_habitat',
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
 * What a protection feature carries (spec 08 §5.5). The optional ones are left out, never
 * null, when the data has no value.
 */
export interface ProtectionProperties {
	kind: ProtectionKind;
	/** The Estonian label, e.g. "looduskaitseala", "sihtkaitsevöönd", "rändrahn". */
	label: string;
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
