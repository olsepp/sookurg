/**
 * Measuring on foot, the pure parts (spec 15 §4.2, §7.2, §7.3): whether a GPS fix is good
 * enough to lay down a point, a track's thinning while walking, and simplifying a finished
 * track to a line of at most `MAX_LINE_POINTS` points. Coordinates are EPSG:4326
 * (`[lon, lat]`); distances are metres on the ground.
 */
import { fromLonLat, toLonLat } from 'ol/proj';
import {
	distanceMeters,
	nearestOnOutline,
	ON_OUTLINE,
	snap,
	type BorderPosition,
	type LonLat,
	type Outline
} from './measure';

/** A worse fix (accuracy in metres) lays down no measuring point; it is still shown. */
export const MAX_ACCURACY = 20;

/** The location lookup waits for a fix at least this good (metres, spec 15 §5.2). */
export const LOOKUP_ACCURACY = 50;

/** An older fix (ms) lays down no point: the phone has lost the signal. */
export const MAX_FIX_AGE = 10_000;

/** A track point is added once the fix is this far (metres) from the last one. */
export const TRACK_SPACING = 5;

/** Raw track points kept while walking (about 25 km at 5 m). */
export const MAX_TRACK_POINTS = 5000;

/** A GPS start or end point this close (metres) to a visible outline asks to go onto it. */
export const BORDER_ASK_METERS = 15;

/** How many outlines the border question lists (spec 15 §7.6). */
export const MAX_BORDER_CANDIDATES = 3;

/**
 * "Pane piirile" puts the point on an outline's corner within this many metres of the GPS
 * point, else at the outline's nearest place (spec 15 §7.6: a corner nearby wins).
 */
export const BORDER_CORNER_METERS = 5;

/** "Võta tagasi" during a track drops the points of this many ms (spec 15 §7.2). */
export const UNDO_TRACK_MS = 10_000;

/** One position from the browser. */
export interface Fix {
	point: LonLat;
	/** Metres, from `coords.accuracy`. */
	accuracy: number;
	/** Milliseconds, as `Date.now()`. */
	time: number;
}

/** Whether `fix` may lay down a point at `now`: accurate enough and not too old. */
export function usable(fix: Fix, now: number, maxAccuracy = MAX_ACCURACY): boolean {
	return (
		Number.isFinite(fix.accuracy) && fix.accuracy <= maxAccuracy && now - fix.time <= MAX_FIX_AGE
	);
}

/** One point of a track being recorded. */
export interface TrackPoint {
	point: LonLat;
	/** Added by hand ("Lisa punkt siia" or a click): never simplified away. */
	pinned: boolean;
	/** When it was taken (ms), for "Võta tagasi". */
	time: number;
}

/**
 * Floating point slack for the spacing, so a fix exactly `TRACK_SPACING` away counts as far
 * enough (1 mm).
 */
const SPACING_SLACK = 0.001;

/**
 * `track` with `fix` added, or `track` itself when the fix is too close to the last point.
 * A manual point is always added, pinned, and the next automatic one is spaced from it.
 */
export function addFix(
	track: readonly TrackPoint[],
	fix: Pick<Fix, 'point' | 'time'>,
	{ manual = false }: { manual?: boolean } = {}
): readonly TrackPoint[] {
	const last = track.at(-1);
	if (
		!manual &&
		last !== undefined &&
		distanceMeters(last.point, fix.point) < TRACK_SPACING - SPACING_SLACK
	) {
		return track;
	}
	return [...track, { point: [...fix.point], pinned: manual, time: fix.time }];
}

/** The raw track's length on the ground (metres). */
export function trackLength(track: readonly TrackPoint[]): number {
	let sum = 0;
	for (let i = 1; i < track.length; i++) sum += distanceMeters(track[i - 1].point, track[i].point);
	return sum;
}

/** The mean Earth radius `ol/sphere` uses, so the local metres agree with `distanceMeters`. */
const EARTH_RADIUS = 6371008.8;
const RADIANS = Math.PI / 180;

/**
 * `points` in metres on a plane touching the Earth at the first point (east, north). Good to
 * a few centimetres over a few kilometres, which is all a walk covers.
 */
function toLocal(points: readonly LonLat[]): [number, number][] {
	if (points.length === 0) return [];
	const [lon0, lat0] = points[0];
	const east = Math.cos(lat0 * RADIANS) * EARTH_RADIUS * RADIANS;
	const north = EARTH_RADIUS * RADIANS;
	return points.map(([lon, lat]) => [(lon - lon0) * east, (lat - lat0) * north]);
}

/** The distance (metres) from `p` to the segment `a`–`b`, all local. */
function segmentDistance(p: number[], a: number[], b: number[]): number {
	const dx = b[0] - a[0];
	const dy = b[1] - a[1];
	const length2 = dx * dx + dy * dy;
	let t = length2 === 0 ? 0 : ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length2;
	t = Math.max(0, Math.min(1, t));
	return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/**
 * Douglas–Peucker in metres: `points` without those closer than `toleranceM` to the line
 * through the ones kept. The first and the last point are always kept.
 */
export function simplify(points: readonly LonLat[], toleranceM: number): LonLat[] {
	if (points.length <= 2) return points.map((p) => [...p] as LonLat);
	const local = toLocal(points);
	const keep = new Array<boolean>(points.length).fill(false);
	keep[0] = keep[points.length - 1] = true;
	// A stack, not recursion: a 5000-point straight walk would recurse 5000 deep.
	const stack: [number, number][] = [[0, points.length - 1]];
	while (stack.length > 0) {
		const [first, last] = stack.pop()!;
		let farthest = -1;
		let distance = -1;
		for (let i = first + 1; i < last; i++) {
			const d = segmentDistance(local[i], local[first], local[last]);
			if (d > distance) {
				distance = d;
				farthest = i;
			}
		}
		if (farthest !== -1 && distance >= toleranceM) {
			keep[farthest] = true;
			stack.push([first, farthest], [farthest, last]);
		}
	}
	return points.filter((_, i) => keep[i]).map((p) => [...p] as LonLat);
}

/**
 * A finished track as a line of at most `maxPoints` points (spec 15 §7.3): simplified piece
 * by piece between the ends and the pinned points, which are all kept, at 1 m and then
 * doubling the tolerance until it fits. If the ends and the pinned points alone are more than
 * `maxPoints`, those are what is returned (the caller keeps that from happening).
 */
export function simplifyTrack(track: readonly TrackPoint[], maxPoints: number): LonLat[] {
	if (track.length <= 2) return track.map(({ point }) => [...point] as LonLat);
	const anchors = track.flatMap(({ pinned }, i) =>
		i === 0 || i === track.length - 1 || pinned ? [i] : []
	);
	const pieces = anchors
		.slice(1)
		.map((end, k) => track.slice(anchors[k], end + 1).map(({ point }) => point));
	for (let tolerance = 1; ; tolerance *= 2) {
		const line: LonLat[] = [];
		for (const piece of pieces) {
			const kept = simplify(piece, tolerance);
			// Each piece starts where the one before ended.
			line.push(...(line.length === 0 ? kept : kept.slice(1)));
		}
		if (line.length <= maxPoints || line.length === anchors.length) return line;
	}
}

/** An outline a GPS start or end point could go onto (spec 15 §7.6). */
export interface BorderCandidate {
	/** The outline's key (`Outline.key`), for `MapState.chooseBorder`. */
	key: string;
	/** As in the snapping tooltips, e.g. "eraldis 14", "katastriüksus …", "kinnistu". */
	name: string;
	/** Metres from the GPS point to the outline. */
	distance: number;
	/** Where "Pane piirile" puts the point: a corner nearby, else the nearest place. */
	point: LonLat;
	/** Every outline `point` lies on, as a snapped click's `on` (for a border area). */
	on: readonly BorderPosition[];
	/** Those outlines' rings, for `MapState.addAreaPoint`. */
	outlines: readonly Outline[];
}

/** `meters` on the ground as view units (Web Mercator) at latitude `lat`. */
function viewUnits(meters: number, lat: number): number {
	return meters / Math.cos(lat * RADIANS);
}

/**
 * The outlines of `outlines` (view) within `BORDER_ASK_METERS` of the GPS `point`, nearest
 * first, at most `MAX_BORDER_CANDIDATES`, each with where "Pane piirile" would put the point.
 * One per polygon owner (its nearest ring), so the highlighted stand, also among the stands,
 * counts once.
 */
export function borderCandidates(point: LonLat, outlines: readonly Outline[]): BorderCandidate[] {
	const at = fromLonLat(point);
	const cornerTolerance = viewUnits(BORDER_CORNER_METERS, point[1]);
	const nearest = new Map<string, BorderCandidate>();
	for (const outline of outlines) {
		const edge = nearestOnOutline(outline, at);
		const distance = distanceMeters(point, lonLat(edge.point));
		if (distance > BORDER_ASK_METERS) continue;
		const owner = outline.key.split('#')[0];
		const known = nearest.get(owner);
		if (known && known.distance <= distance) continue;

		const corner = snap(at, [outline], cornerTolerance);
		const onto = corner?.corner ? corner.point : edge.point;
		// Every outline the new place lies on, not only this one (a shared border).
		const on = snap(onto, outlines, ON_OUTLINE)?.on ?? [];
		const keys = new Set(on.map((position) => position.key));
		nearest.set(owner, {
			key: outline.key,
			name: outline.name,
			distance,
			point: lonLat(onto),
			on,
			outlines: outlines.filter((o) => keys.has(o.key))
		});
	}
	return [...nearest.values()]
		.sort((a, b) => a.distance - b.distance)
		.slice(0, MAX_BORDER_CANDIDATES);
}

function lonLat(coordinate: number[]): LonLat {
	const [lon, lat] = toLonLat(coordinate);
	return [lon, lat];
}
