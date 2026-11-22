import type { GeoFeature } from '../chat/types';
import { formatHectares } from './species';

/** The legend groups of forest notifications (spec 13 §3, §8.3), in legend order. */
export const NOTIFICATION_GROUPS = ['clear_cut', 'regeneration', 'tending', 'other'] as const;

export type NotificationGroup = (typeof NOTIFICATION_GROUPS)[number];

/**
 * What a notification feature carries (spec 13 §5.2, §5.4): one stand's work. Null when the
 * register has no value.
 */
export interface NotificationProperties {
	/** `teatise_nr`, e.g. "50001248681". */
	number: string | null;
	/** The unit of the land it lies on (a property's: the one it overlaps most). */
	cadastral_id: string | null;
	/** The cadastral number it was filed for, only when it differs (a former unit). */
	filed_for?: string;
	/** The stand number in the notification ("HA160-15", "7"); null for none (e.g. trassiraie). */
	stand: string | null;
	/** The Estonian name, e.g. "lageraie"; an unknown code as itself. */
	work_type: string | null;
	/** `too_kood`, e.g. "LR". */
	work_code: string | null;
	group: NotificationGroup;
	area_ha: number | null;
	/** Whole m³; null when the register doesn't give it. */
	volume_m3: number | null;
	/** The decision's date, `YYYY-MM-DD`. */
	decided: string | null;
	/** Valid until, `YYYY-MM-DD`. */
	valid_until: string | null;
}

export interface NotificationFeature {
	type: 'Feature';
	/** The notification's own polygon, never the stand's. */
	geometry: GeoFeature['geometry'];
	properties: NotificationProperties;
}

/** The valid forest notifications on one scope's land, from the map endpoints (spec 13 §7). */
export interface NotificationCollection {
	type: 'FeatureCollection';
	features: NotificationFeature[];
}

/** Which way the hatch lines run: rising (`/`), falling (`\`) or both. */
export type HatchDirection = 'up' | 'down' | 'cross';

/**
 * How a group is drawn (spec 13 §8.3): the one place that defines it, for the map and the
 * legend. Hatching and an outline, never a solid fill, so the stands' species colours show.
 */
export interface NotificationStyle {
	/** Outline and hatch colour, `#rrggbb`. */
	color: string;
	/** Outline width in px. */
	width: number;
	/** An OpenLayers line dash (px); none for a solid line. */
	dash?: readonly number[];
	hatch: {
		direction: HatchDirection;
		/** The distance between two lines, across them, in px. */
		spacing: number;
		/** Line width in px. */
		width: number;
	};
}

/** One dark colour that no other layer uses for a fill. */
const INK = '#1c1917';

/** The starting styles of spec 13 §8.3; they await a check by eye. */
export const NOTIFICATION_STYLES: Readonly<Record<NotificationGroup, NotificationStyle>> = {
	clear_cut: { color: INK, width: 2, hatch: { direction: 'up', spacing: 5, width: 1.5 } },
	regeneration: { color: INK, width: 2, hatch: { direction: 'up', spacing: 10, width: 1 } },
	tending: {
		color: INK,
		width: 1.5,
		dash: [6, 4],
		hatch: { direction: 'down', spacing: 10, width: 1 }
	},
	other: {
		color: INK,
		width: 1.5,
		dash: [6, 4],
		hatch: { direction: 'cross', spacing: 10, width: 1 }
	}
};

/** The legend's names (spec 13 §3). */
const LEGEND_LABELS: Readonly<Record<NotificationGroup, string>> = {
	clear_cut: 'Lageraie',
	regeneration: 'Muu uuendusraie',
	tending: 'Hooldusraie',
	other: 'Muu'
};

export interface NotificationLegendRow {
	group: NotificationGroup;
	label: string;
	style: NotificationStyle;
	count: number;
	areaHa: number;
	/** E.g. "1,42 ha". */
	area: string;
}

/**
 * The legend (spec 13 §8.3): one row per group present, in `NOTIFICATION_GROUPS` order, with
 * its count and total area. A feature of a group this client doesn't know counts as `other`;
 * one without an area still counts.
 */
export function notificationLegend(
	features: readonly NotificationFeature[]
): NotificationLegendRow[] {
	const totals = new Map<NotificationGroup, { count: number; area: number }>();
	for (const feature of features) {
		const group = groupOf(feature.properties?.group);
		const area = feature.properties?.area_ha;
		const total = totals.get(group) ?? { count: 0, area: 0 };
		total.count += 1;
		total.area += typeof area === 'number' ? area : 0;
		totals.set(group, total);
	}
	return NOTIFICATION_GROUPS.filter((group) => totals.has(group)).map((group) => {
		const { count, area } = totals.get(group)!;
		const areaHa = Math.round(area * 100) / 100;
		return {
			group,
			label: LEGEND_LABELS[group],
			style: NOTIFICATION_STYLES[group],
			count,
			areaHa,
			area: formatHectares(areaHa)
		};
	});
}

/** A known legend group, else `other`. */
export function groupOf(group: unknown): NotificationGroup {
	return (NOTIFICATION_GROUPS as readonly unknown[]).includes(group)
		? (group as NotificationGroup)
		: 'other';
}

/** A line segment on a pattern tile, `[x1, y1, x2, y2]` in device pixels (y down). */
export type Segment = readonly [number, number, number, number];

export interface HatchTile {
	/** The square tile's side, in device pixels. */
	size: number;
	lineWidth: number;
	segments: readonly Segment[];
}

/**
 * The repeating tile of a group's hatch, for an OpenLayers `CanvasPattern` fill: diagonal
 * lines `spacing` px apart (across them), drawn corner to corner, plus the bits of the
 * neighbouring tiles' lines that reach into the corners, so the tiles join without gaps.
 * `ratio` is the device pixel ratio the map draws at.
 */
export function hatchTile(hatch: NotificationStyle['hatch'], ratio = 1): HatchTile {
	const size = Math.max(2, Math.round(hatch.spacing * Math.SQRT2 * ratio));
	const lineWidth = hatch.width * ratio;
	const w = lineWidth; // how far the corner bits reach
	const s = size;
	const up: Segment[] = [
		[0, s, s, 0],
		[-w, w, w, -w],
		[s - w, s + w, s + w, s - w]
	];
	const down: Segment[] = [
		[0, 0, s, s],
		[s - w, -w, s + w, w],
		[-w, s - w, w, s + w]
	];
	const segments =
		hatch.direction === 'up' ? up : hatch.direction === 'down' ? down : [...up, ...down];
	return { size, lineWidth, segments };
}

/**
 * The CSS background of a legend swatch: the same hatch as `repeating-linear-gradient`s. A
 * gradient's angle points across its stripes, so rising lines (`/`) take 135deg.
 */
export function hatchBackground(style: NotificationStyle): string {
	const { direction, spacing, width } = style.hatch;
	const stripes = (angle: number) =>
		`repeating-linear-gradient(${angle}deg, ${style.color} 0 ${width}px, transparent ${width}px ${spacing}px)`;
	if (direction === 'up') return stripes(135);
	if (direction === 'down') return stripes(45);
	return `${stripes(135)}, ${stripes(45)}`;
}

/** The layer's attribution on the map. */
export const NOTIFICATION_ATTRIBUTION = 'Metsateatised: Keskkonnaagentuur (metsaregister)';
