/**
 * The measuring tool's pure parts: the distance between two points and how it is shown.
 * Coordinates are EPSG:4326 (`[lon, lat]`).
 */
import { getDistance } from 'ol/sphere';

/** `[lon, lat]`. */
export type LonLat = [number, number];

/** Which unit the measured distance is shown in. */
export type DistanceUnit = 'm' | 'km';

export const DISTANCE_UNITS: readonly DistanceUnit[] = ['m', 'km'];

/** How many finished lines the map holds at once. */
export const MAX_MEASUREMENTS = 5;

/** One finished line. */
export interface Measurement {
	/** Unique while the map state lives, for list keys; not shown. */
	id: number;
	from: LonLat;
	to: LonLat;
	/** The distance on the ground. */
	meters: number;
}

/**
 * The distance on the ground in metres (great circle). Not the distance on the Web Mercator
 * view: at Estonia's latitude that is about 1.9 times too long.
 */
export function distanceMeters(a: LonLat, b: LonLat): number {
	return getDistance(a, b);
}

const METRES = new Intl.NumberFormat('et-EE', { maximumFractionDigits: 0 });
const KILOMETRES = new Intl.NumberFormat('et-EE', {
	minimumFractionDigits: 2,
	maximumFractionDigits: 2
});

/** `1234.5` -> `"1 235 m"` or `"1,23 km"` (Estonian: decimal comma, space between thousands). */
export function formatDistance(meters: number, unit: DistanceUnit): string {
	return unit === 'km' ? `${KILOMETRES.format(meters / 1000)} km` : `${METRES.format(meters)} m`;
}
