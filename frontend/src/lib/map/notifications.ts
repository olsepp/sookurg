import type { GeoFeature } from '../chat/types';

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
