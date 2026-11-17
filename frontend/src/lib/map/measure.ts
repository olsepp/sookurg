/**
 * The measuring tools' pure parts: distances, areas, whether an area's sides cross, and how
 * lengths and areas are shown. Coordinates are EPSG:4326 (`[lon, lat]`).
 */
import Polygon from 'ol/geom/Polygon';
import { fromLonLat } from 'ol/proj';
import { getArea, getDistance } from 'ol/sphere';

/** `[lon, lat]`. */
export type LonLat = [number, number];

/**
 * The unit switch of the measuring tools, for lines and areas alike: `m` (m, m²), `ha`
 * (m, ha) or `km` (km, km²).
 */
export type MeasureUnit = 'm' | 'ha' | 'km';

export const MEASURE_UNITS: readonly MeasureUnit[] = ['m', 'ha', 'km'];

/** How many finished lines the map holds at once. */
export const MAX_MEASUREMENTS = 5;

/** How many finished areas the map holds at once. */
export const MAX_AREAS = 3;

/** One finished line. */
export interface Measurement {
	/** Unique while the map state lives, for list keys; not shown. */
	id: number;
	from: LonLat;
	to: LonLat;
	/** The distance on the ground. */
	meters: number;
}

/** One finished area: a closed outline whose sides don't cross. */
export interface AreaMeasurement {
	/** Unique while the map state lives, for list keys; not shown. */
	id: number;
	/** The corners in drawing order, at least 3; the first is not repeated at the end. */
	points: LonLat[];
	/** Each side's length on the ground: corner i to i + 1, the last back to the first. */
	sides: number[];
	/** The area on the ground. */
	squareMeters: number;
}

/**
 * The distance on the ground in metres (great circle). Not the distance on the Web Mercator
 * view: at Estonia's latitude that is about 1.9 times too long.
 */
export function distanceMeters(a: LonLat, b: LonLat): number {
	return getDistance(a, b);
}

/** The side lengths of the closed outline through `points`, the closing side last. */
export function sideLengths(points: readonly LonLat[]): number[] {
	return points.map((point, i) => distanceMeters(point, points[(i + 1) % points.length]));
}

/** The area on the ground in m² of the closed outline through `points` (not on the view). */
export function areaSquareMeters(points: readonly LonLat[]): number {
	if (points.length < 3) return 0;
	const ring = [...points, points[0]];
	return getArea(new Polygon([ring]), { projection: 'EPSG:4326' });
}

/**
 * Whether the side from the last of `points` to `next` would cross or touch an earlier side
 * (other than the one it continues). With `next` equal to the first point this checks the
 * closing side, which may touch the first side at the first point. The check is made on the
 * Web Mercator view, where the sides are drawn straight.
 */
export function crossesOutline(points: readonly LonLat[], next: LonLat): boolean {
	const n = points.length;
	if (n < 2) return false;
	const view = points.map((p) => fromLonLat(p));
	const from = view[n - 1];
	const to = fromLonLat(next);
	const closing = next[0] === points[0][0] && next[1] === points[0][1];
	// Sides i -> i + 1; the last one (n - 2 -> n - 1) shares `from`, the first one shares the
	// first point when closing.
	for (let i = closing ? 1 : 0; i < n - 2; i++) {
		if (segmentsMeet(from, to, view[i], view[i + 1])) return true;
	}
	return false;
}

/**
 * Whether two sides of the outline through `points` cross or touch, other than neighbours at
 * their shared point. `closed`: with the side from the last point back to the first.
 */
export function selfCrosses(points: readonly LonLat[], closed: boolean): boolean {
	const n = points.length;
	const view = points.map((p) => fromLonLat(p));
	const sides = closed ? n : n - 1;
	for (let i = 0; i < sides; i++) {
		for (let j = i + 2; j < sides; j++) {
			if (closed && i === 0 && j === n - 1) continue; // neighbours at the first point
			if (segmentsMeet(view[i], view[(i + 1) % n], view[j], view[(j + 1) % n])) return true;
		}
	}
	return false;
}

/** An area with corners `points`: its side lengths and area measured. */
export function makeArea(id: number, points: readonly LonLat[]): AreaMeasurement {
	return {
		id,
		points: [...points],
		sides: sideLengths(points),
		squareMeters: areaSquareMeters(points)
	};
}

/** Everything measured on the map: what a dragged point changes. */
export interface Sketch {
	measurements: readonly Measurement[];
	/** The first point of the line being drawn. */
	measureStart: LonLat | null;
	areas: readonly AreaMeasurement[];
	/** The points of the area being drawn. */
	areaPoints: readonly LonLat[];
}

/** One point that can be dragged. */
export type PointHandle =
	/** One end of a finished line. */
	| { kind: 'line'; id: number; end: 'from' | 'to' }
	/** The first point of the line being drawn. */
	| { kind: 'start' }
	/** A corner of a finished area. */
	| { kind: 'area'; id: number; index: number }
	/** A point of the area being drawn. */
	| { kind: 'drawing'; index: number };

/**
 * `sketch` with the point `handle` moved to `to`, its lengths and areas measured again.
 * `valid` is false when the move makes an area's sides cross (the area being drawn: its
 * sides so far); the moved sketch is still returned, to show it. Null if there is no such
 * point.
 */
export function movePoint(
	sketch: Sketch,
	handle: PointHandle,
	to: LonLat
): { sketch: Sketch; valid: boolean } | null {
	switch (handle.kind) {
		case 'start':
			if (sketch.measureStart === null) return null;
			return { sketch: { ...sketch, measureStart: to }, valid: true };
		case 'line': {
			const line = sketch.measurements.find((l) => l.id === handle.id);
			if (!line) return null;
			const ends = { from: line.from, to: line.to, [handle.end]: to };
			const moved = { ...line, ...ends, meters: distanceMeters(ends.from, ends.to) };
			const measurements = sketch.measurements.map((l) => (l === line ? moved : l));
			return { sketch: { ...sketch, measurements }, valid: true };
		}
		case 'area': {
			const area = sketch.areas.find((a) => a.id === handle.id);
			if (!area || handle.index >= area.points.length) return null;
			const points = replaced(area.points, handle.index, to);
			const moved = makeArea(area.id, points);
			const areas = sketch.areas.map((a) => (a === area ? moved : a));
			return { sketch: { ...sketch, areas }, valid: !selfCrosses(points, true) };
		}
		case 'drawing': {
			if (handle.index >= sketch.areaPoints.length) return null;
			const areaPoints = replaced(sketch.areaPoints, handle.index, to);
			return { sketch: { ...sketch, areaPoints }, valid: !selfCrosses(areaPoints, false) };
		}
	}
}

function replaced(points: readonly LonLat[], index: number, point: LonLat): LonLat[] {
	return points.map((p, i) => (i === index ? point : p));
}

/** Whether the segments p-q and a-b share a point. */
function segmentsMeet(p: number[], q: number[], a: number[], b: number[]): boolean {
	const d1 = orientation(a, b, p);
	const d2 = orientation(a, b, q);
	const d3 = orientation(p, q, a);
	const d4 = orientation(p, q, b);
	if (d1 * d2 < 0 && d3 * d4 < 0) return true;
	return (
		(d1 === 0 && onSegment(a, b, p)) ||
		(d2 === 0 && onSegment(a, b, q)) ||
		(d3 === 0 && onSegment(p, q, a)) ||
		(d4 === 0 && onSegment(p, q, b))
	);
}

/** The sign of the turn a -> b -> c: 1 left, -1 right, 0 on one line. */
function orientation(a: number[], b: number[], c: number[]): number {
	return Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
}

/** Whether `c`, on the line through a and b, lies between them. */
function onSegment(a: number[], b: number[], c: number[]): boolean {
	return (
		Math.min(a[0], b[0]) <= c[0] &&
		c[0] <= Math.max(a[0], b[0]) &&
		Math.min(a[1], b[1]) <= c[1] &&
		c[1] <= Math.max(a[1], b[1])
	);
}

const WHOLE = new Intl.NumberFormat('et-EE', { maximumFractionDigits: 0 });
const TWO_DECIMALS = new Intl.NumberFormat('et-EE', {
	minimumFractionDigits: 2,
	maximumFractionDigits: 2
});

/**
 * `1234.5` -> `"1235 m"` or `"1,23 km"` (Estonian: decimal comma, space between thousands).
 * Lengths are in metres for `ha` too.
 */
export function formatDistance(meters: number, unit: MeasureUnit): string {
	return unit === 'km' ? `${TWO_DECIMALS.format(meters / 1000)} km` : `${WHOLE.format(meters)} m`;
}

/** `12345` -> `"12 345 m²"`, `"1,23 ha"` or `"0,01 km²"`. */
export function formatArea(squareMeters: number, unit: MeasureUnit): string {
	if (unit === 'ha') return `${TWO_DECIMALS.format(squareMeters / 10_000)} ha`;
	if (unit === 'km') return `${TWO_DECIMALS.format(squareMeters / 1_000_000)} km²`;
	return `${WHOLE.format(squareMeters)} m²`;
}
