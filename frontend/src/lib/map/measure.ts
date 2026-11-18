/**
 * The measuring tools' pure parts: distances, areas, whether an area's sides cross, how
 * lengths and areas are shown, and snapping points to the outlines on the map. Coordinates
 * are EPSG:4326 (`[lon, lat]`), except the outlines and snapping, which work on the view
 * (Web Mercator, like the screen).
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

/** A coordinate on the view: Web Mercator `[x, y]`, like the screen (not metres on the ground). */
export type ViewCoordinate = readonly number[];

/** What a visible polygon on the map is (spec 10 §4.1): its outlines' key and name. */
export type OutlineOwner =
	| { kind: 'unit'; cadastralId: string }
	| { kind: 'property' }
	| { kind: 'stand'; cadastralId: string; stand: string };

/**
 * One ring of a visible polygon, a snap target: an outer ring or a hole, of a unit, the
 * kinnistu boundary or a stand. Each part of a multipolygon has its own rings.
 */
export interface Outline {
	/** `unit:<cadastral_id>`, `property` or `stand:<cadastral_id>/<stand>`, then `#<polygon>.<ring>`. */
	key: string;
	/** For the UI: "katastriüksus 81501:004:0038", "kinnistu", "eraldis 14". */
	name: string;
	/** The corners on the view, closed: the last repeats the first. */
	ring: readonly ViewCoordinate[];
	/** The area the ring encloses on the view, for comparing outlines (not a ground area). */
	area: number;
}

/** Where a point lies on an outline: on edge `edge` (corner `edge` to `edge + 1`), `fraction` along it. */
export interface BorderPosition {
	key: string;
	edge: number;
	/** 0 at the edge's first corner, up to (not including) 1; a corner is its next edge at 0. */
	fraction: number;
}

/** A point moved onto an outline. */
export interface Snapped {
	/** Where the point goes, on the view. */
	point: number[];
	/** It went onto a corner (else onto an edge). */
	corner: boolean;
	/** Every outline the point lies on (within `ON_OUTLINE`), once each. */
	on: BorderPosition[];
}

/** How close (view units, about 5 cm on the ground in Estonia) a point is to lie on an outline. */
export const ON_OUTLINE = 0.1;

/**
 * The outlines of one polygon feature: every ring of a Polygon or MultiPolygon (holes too),
 * with view coordinates. Other geometries have none.
 */
export function outlinesOf(
	owner: OutlineOwner,
	geometry: { type: string; coordinates: unknown } | null
): Outline[] {
	let polygons: number[][][][];
	if (geometry?.type === 'Polygon') polygons = [geometry.coordinates as number[][][]];
	else if (geometry?.type === 'MultiPolygon') polygons = geometry.coordinates as number[][][][];
	else return [];

	const { key, name } = describeOwner(owner);
	return polygons.flatMap((rings, p) =>
		rings.flatMap((coordinates, r) => {
			const ring = closed(coordinates);
			if (ring.length < 4) return []; // not a ring: fewer than 3 corners
			return [{ key: `${key}#${p}.${r}`, name, ring, area: Math.abs(signedArea(ring)) }];
		})
	);
}

function describeOwner(owner: OutlineOwner): { key: string; name: string } {
	switch (owner.kind) {
		case 'unit':
			return { key: `unit:${owner.cadastralId}`, name: `katastriüksus ${owner.cadastralId}` };
		case 'property':
			return { key: 'property', name: 'kinnistu' };
		case 'stand':
			return {
				key: `stand:${owner.cadastralId}/${owner.stand}`,
				name: `eraldis ${owner.stand}`
			};
	}
}

/** `ring` with its first corner repeated at the end, if it isn't already. */
function closed(ring: readonly number[][]): number[][] {
	if (ring.length === 0) return [];
	const first = ring[0];
	const last = ring[ring.length - 1];
	return first[0] === last[0] && first[1] === last[1] ? [...ring] : [...ring, first];
}

/** The shoelace area of a closed ring: positive counter-clockwise. */
function signedArea(ring: readonly ViewCoordinate[]): number {
	let sum = 0;
	for (let i = 0; i < ring.length - 1; i++) {
		sum += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
	}
	return sum / 2;
}

/**
 * Where `pointer` (view) snaps to (spec 10 §5.1): the nearest corner of `outlines` within
 * `tolerance` (view units), else the nearest point on an edge within it; null if neither is.
 * `on` lists every outline the snapped point lies on; outlines with the same key (the
 * highlighted stand is also in the stands layer) count once.
 */
export function snap(
	pointer: ViewCoordinate,
	outlines: readonly Outline[],
	tolerance: number
): Snapped | null {
	let point: number[] | null = null;
	let corner = false;
	let best = tolerance;
	for (const { ring } of outlines) {
		for (let i = 0; i < ring.length - 1; i++) {
			const d = Math.hypot(ring[i][0] - pointer[0], ring[i][1] - pointer[1]);
			if (d <= best) {
				best = d;
				point = [ring[i][0], ring[i][1]];
				corner = true;
			}
		}
	}
	if (point === null) {
		for (const outline of outlines) {
			const near = nearestOn(outline.ring, pointer);
			if (near.distance <= best) {
				best = near.distance;
				point = near.point;
			}
		}
	}
	if (point === null) return null;

	const on: BorderPosition[] = [];
	for (const { key, ring } of outlines) {
		if (on.some((position) => position.key === key)) continue;
		const near = nearestOn(ring, point);
		if (near.distance <= ON_OUTLINE) on.push({ key, edge: near.edge, fraction: near.fraction });
	}
	return { point, corner, on };
}

/** The point of the closed `ring` nearest to `p`: on which edge, how far along, how far away. */
function nearestOn(
	ring: readonly ViewCoordinate[],
	p: ViewCoordinate
): { point: number[]; edge: number; fraction: number; distance: number } {
	const edges = ring.length - 1;
	let nearest = { point: [ring[0][0], ring[0][1]], edge: 0, fraction: 0, distance: Infinity };
	for (let i = 0; i < edges; i++) {
		const a = ring[i];
		const b = ring[i + 1];
		const dx = b[0] - a[0];
		const dy = b[1] - a[1];
		const length2 = dx * dx + dy * dy;
		const t =
			length2 === 0
				? 0
				: Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length2));
		const point = [a[0] + t * dx, a[1] + t * dy];
		const distance = Math.hypot(point[0] - p[0], point[1] - p[1]);
		if (distance < nearest.distance) nearest = { point, edge: i, fraction: t, distance };
	}
	// The end of an edge is the start of the next: a corner is always at fraction 0.
	if (nearest.fraction === 1)
		nearest = { ...nearest, edge: (nearest.edge + 1) % edges, fraction: 0 };
	return nearest;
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
