/**
 * The measuring tools' pure parts: distances, areas, whether an area's sides cross, how
 * lengths and areas are shown, and snapping points to the outlines on the map. Coordinates
 * are EPSG:4326 (`[lon, lat]`), except the outlines and snapping, which work on the view
 * (Web Mercator, like the screen).
 */
import Polygon from 'ol/geom/Polygon';
import { fromLonLat, toLonLat } from 'ol/proj';
import { getArea, getDistance } from 'ol/sphere';
import type { MapNote } from './notes';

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

/** How many points a line can have (spec 12 §4.3). Mirrored by the backend's `MAX_LINE_POINTS`. */
export const MAX_LINE_POINTS = 100;

/**
 * One finished line, drawn by either line tool: a straight line has 2 points, a multi-point
 * line 2 or more (spec 12 §4.1).
 */
export interface Measurement {
	/** Unique while the map state lives, for list keys; not shown. */
	id: number;
	/** The points in drawing order, at least 2. */
	points: LonLat[];
	/** Each segment's length on the ground: point i to i + 1. */
	segments: number[];
	/** The total: the sum of `segments`. */
	meters: number;
}

/** A line through `points`: its segments and total measured. */
export function makeLine(id: number, points: readonly LonLat[]): Measurement {
	const segments = points.slice(1).map((point, i) => distanceMeters(points[i], point));
	return {
		id,
		points: [...points],
		segments,
		meters: segments.reduce((sum, length) => sum + length, 0)
	};
}

/** One finished area: a closed outline whose sides don't cross. */
export interface AreaMeasurement {
	/** Unique while the map state lives, for list keys; not shown. */
	id: number;
	/**
	 * The corners in drawing order, at least 3; the first is not repeated at the end. A border
	 * area: the drawn points, then the outline's corners on the way back to the first.
	 */
	points: LonLat[];
	/**
	 * Each side's length on the ground: corner i to i + 1, the last back to the first. A border
	 * area: only the drawn sides (the labelled ones, spec 10 §6.4).
	 */
	sides: number[];
	/** The area on the ground. */
	squareMeters: number;
	/** Set on an area closed along an outline (spec 10 §6.5). */
	border?: AreaBorder;
}

/**
 * Which way a border area goes round its outline, from the last drawn point back to the
 * first: in the ring's corner order (`forward`) or against it (`backward`).
 */
export type BorderDirection = 'forward' | 'backward';

/**
 * How a border area is closed: a copy of the outline's ring, so it doesn't depend on the
 * layers (unticking "Eraldised" keeps it as it is), and where its drawn line meets the ring.
 */
export interface AreaBorder {
	/** The outline's name, e.g. "eraldis 14", for the list row's tooltip. */
	name: string;
	/** The outline's ring on the view, closed. */
	ring: readonly ViewCoordinate[];
	direction: BorderDirection;
	/** Where the first drawn point lies on the ring. */
	start: BorderPosition;
	/** Where the last drawn point lies on the ring. */
	end: BorderPosition;
	/** How many of the area's points were drawn (the first ones, at least 2). */
	drawn: number;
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

/**
 * A border area with the drawn points `drawn`, closed along `border.ring` the way
 * `border.direction` says: its corners, drawn side lengths and area measured.
 */
export function makeBorderArea(
	id: number,
	drawn: readonly LonLat[],
	border: Omit<AreaBorder, 'drawn'>
): AreaMeasurement {
	const points = borderShape(drawn, border.ring, border.start, border.end, border.direction);
	return {
		id,
		points,
		sides: drawn.slice(1).map((point, i) => distanceMeters(drawn[i], point)),
		squareMeters: areaSquareMeters(points),
		border: { ...border, drawn: drawn.length }
	};
}

/** One of the two shapes a drawn line and an outline make (spec 10 §6.3). */
export interface BorderSide {
	/** The drawn points, then the outline's corners on the way back to the first. */
	points: LonLat[];
	/** The area on the ground. */
	squareMeters: number;
	/** Its sides don't cross, and the drawn line crosses neither the outline nor itself. */
	valid: boolean;
	direction: BorderDirection;
}

/**
 * The two sides that the drawn line `points` (first and last on the closed view `ring`, at
 * `start` and `end`) makes with the ring: one going round the ring each way from the last
 * point back to the first, the ring's corners on the way copied in. The larger first. Both
 * are invalid when the line crosses the ring between its ends, or itself.
 */
export function closeAlong(
	points: readonly LonLat[],
	ring: readonly ViewCoordinate[],
	start: BorderPosition,
	end: BorderPosition
): [BorderSide, BorderSide] {
	const lineValid =
		points.length >= 2 && !selfCrosses(points, false) && !lineCrossesRing(points, ring, start, end);
	const sides = (['forward', 'backward'] as const).map((direction): BorderSide => {
		const shape = borderShape(points, ring, start, end, direction);
		return {
			points: shape,
			squareMeters: areaSquareMeters(shape),
			valid: lineValid && shape.length >= 3 && !selfCrosses(shape, true),
			direction
		};
	});
	sides.sort((a, b) => b.squareMeters - a.squareMeters);
	return [sides[0], sides[1]];
}

/** The drawn `points`, then the ring's corners from `end` round to `start` going `direction`. */
function borderShape(
	points: readonly LonLat[],
	ring: readonly ViewCoordinate[],
	start: BorderPosition,
	end: BorderPosition,
	direction: BorderDirection
): LonLat[] {
	const n = ring.length - 1;
	const from = end.edge + end.fraction;
	// How far round the ring (in edges) the side goes; the two ways add up to the whole ring.
	const forward = modulo(start.edge + start.fraction - from, n);
	const span = direction === 'forward' ? forward : n - forward;
	const corners: { at: number; k: number }[] = [];
	for (let k = 0; k < n; k++) {
		const at = direction === 'forward' ? modulo(k - from, n) : modulo(from - k, n);
		// Strictly between the ends: a corner the end or the start lies on is that point.
		if (at > 0 && at < span) corners.push({ at, k });
	}
	corners.sort((a, b) => a.at - b.at);
	return [...points, ...corners.map(({ k }) => toLonLatPair(ring[k]))];
}

/**
 * Whether the drawn line `points` meets the closed view `ring` anywhere but at its two ends
 * (the first point at `start`, the last at `end`).
 */
function lineCrossesRing(
	points: readonly LonLat[],
	ring: readonly ViewCoordinate[],
	start: BorderPosition,
	end: BorderPosition
): boolean {
	const n = ring.length - 1;
	const view = points.map((p) => fromLonLat(p));
	// The edges an end lies on: its own, and the one before when it is on a corner.
	const edgesAt = (position: BorderPosition) =>
		position.fraction === 0 ? [position.edge, modulo(position.edge - 1, n)] : [position.edge];
	const atStart = edgesAt(start);
	const atEnd = edgesAt(end);
	const last = view.length - 2;
	for (let i = 0; i <= last; i++) {
		for (let j = 0; j < n; j++) {
			if (i === 0 && atStart.includes(j)) continue;
			if (i === last && atEnd.includes(j)) continue;
			if (segmentsMeet(view[i], view[i + 1], [...ring[j]], [...ring[j + 1]])) return true;
		}
	}
	return false;
}

function modulo(a: number, n: number): number {
	return ((a % n) + n) % n;
}

function toLonLatPair(coordinate: ViewCoordinate): LonLat {
	const [lon, lat] = toLonLat([...coordinate]);
	return [lon, lat];
}

/** Everything measured on the map: what a dragged point changes. */
export interface Sketch {
	measurements: readonly Measurement[];
	/** The points of the line being drawn (either line tool), empty when none is. */
	linePoints: readonly LonLat[];
	areas: readonly AreaMeasurement[];
	/** The points of the area being drawn. */
	areaPoints: readonly LonLat[];
	notes: readonly MapNote[];
}

/** One point that can be dragged. */
export type PointHandle =
	/** A point of a finished line. */
	| { kind: 'line'; id: number; index: number }
	/** A point of the line being drawn. */
	| { kind: 'lineDrawing'; index: number }
	/** A corner of a finished ordinary area. */
	| { kind: 'area'; id: number; index: number }
	/** A drawn point of a border area (the outline's corners have no handle). */
	| { kind: 'border'; id: number; index: number }
	/** A point of the area being drawn. */
	| { kind: 'drawing'; index: number }
	/** A note's marker (spec 14 §6.5); the draft has none. */
	| { kind: 'note'; id: number };

/**
 * `sketch` with the point `handle` moved to `to`, its lengths and areas measured again. A
 * line's or note's move is always valid (a line may cross itself; a note's `edited` stays).
 * `valid` is false when the move makes an area's sides cross (the area being drawn: its sides
 * so far); the moved sketch is still returned, to show it. Null if there is no such point.
 *
 * A border area's end slides along its ring copy to the point nearest `to`, however far;
 * its other drawn points move freely. Its shape is closed along the ring again, the same way
 * round; `valid` is also false when its drawn line would cross the ring (spec 10 §6.2).
 */
export function movePoint(
	sketch: Sketch,
	handle: PointHandle,
	to: LonLat
): { sketch: Sketch; valid: boolean } | null {
	switch (handle.kind) {
		case 'lineDrawing': {
			if (handle.index >= sketch.linePoints.length) return null;
			const linePoints = replaced(sketch.linePoints, handle.index, to);
			return { sketch: { ...sketch, linePoints }, valid: true };
		}
		case 'line': {
			const line = sketch.measurements.find((l) => l.id === handle.id);
			if (!line || handle.index >= line.points.length) return null;
			const moved = makeLine(line.id, replaced(line.points, handle.index, to));
			const measurements = sketch.measurements.map((l) => (l === line ? moved : l));
			return { sketch: { ...sketch, measurements }, valid: true };
		}
		case 'area': {
			const area = sketch.areas.find((a) => a.id === handle.id);
			if (!area || area.border || handle.index >= area.points.length) return null;
			const points = replaced(area.points, handle.index, to);
			const moved = makeArea(area.id, points);
			const areas = sketch.areas.map((a) => (a === area ? moved : a));
			return { sketch: { ...sketch, areas }, valid: !selfCrosses(points, true) };
		}
		case 'border': {
			const area = sketch.areas.find((a) => a.id === handle.id);
			const border = area?.border;
			if (!area || !border || handle.index >= border.drawn) return null;
			let drawn = area.points.slice(0, border.drawn);
			let { start, end } = border;
			const last = border.drawn - 1;
			if (handle.index === 0 || handle.index === last) {
				const near = nearestOn(border.ring, fromLonLat(to));
				const position = { key: start.key, edge: near.edge, fraction: near.fraction };
				drawn = replaced(drawn, handle.index, toLonLatPair(near.point));
				if (handle.index === 0) start = position;
				else end = position;
			} else {
				drawn = replaced(drawn, handle.index, to);
			}
			const moved = makeBorderArea(area.id, drawn, { ...border, start, end });
			const areas = sketch.areas.map((a) => (a === area ? moved : a));
			const valid =
				!selfCrosses(drawn, false) &&
				!lineCrossesRing(drawn, border.ring, start, end) &&
				moved.points.length >= 3 &&
				!selfCrosses(moved.points, true);
			return { sketch: { ...sketch, areas }, valid };
		}
		case 'drawing': {
			if (handle.index >= sketch.areaPoints.length) return null;
			const areaPoints = replaced(sketch.areaPoints, handle.index, to);
			return { sketch: { ...sketch, areaPoints }, valid: !selfCrosses(areaPoints, false) };
		}
		case 'note': {
			const note = sketch.notes.find((n) => n.id === handle.id);
			if (!note) return null;
			const notes = sketch.notes.map((n) => (n === note ? { ...note, point: to } : n));
			return { sketch: { ...sketch, notes }, valid: true };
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

/** The point of `outline`'s ring nearest to `p` (view), and how far it is (view units). */
export function nearestOnOutline(
	outline: Outline,
	p: ViewCoordinate
): { point: number[]; distance: number } {
	const { point, distance } = nearestOn(outline.ring, p);
	return { point, distance };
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
