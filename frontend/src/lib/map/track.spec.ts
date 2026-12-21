import { describe, expect, it } from 'vitest';
import { distanceMeters, MAX_LINE_POINTS, type LonLat } from './measure';
import {
	addFix,
	MAX_ACCURACY,
	MAX_FIX_AGE,
	simplify,
	simplifyTrack,
	TRACK_SPACING,
	trackLength,
	usable,
	type Fix,
	type TrackPoint
} from './track';

const START: LonLat = [26.7, 58.38];
const METRES_PER_DEGREE = 111195.08;

/** `from` moved `east` and `north` metres. */
function moved(from: LonLat, east: number, north = 0): LonLat {
	const cos = Math.cos((from[1] * Math.PI) / 180);
	return [from[0] + east / (METRES_PER_DEGREE * cos), from[1] + north / METRES_PER_DEGREE];
}

function fix(accuracy: number, time: number, point: LonLat = START): Fix {
	return { point, accuracy, time };
}

function points(track: readonly TrackPoint[]): LonLat[] {
	return track.map(({ point }) => point);
}

describe('usable', () => {
	it('takes a fix up to 20 m accuracy', () => {
		expect(MAX_ACCURACY).toBe(20);
		expect(usable(fix(20, 1000), 1000)).toBe(true);
		expect(usable(fix(20.1, 1000), 1000)).toBe(false);
	});

	it('takes a fix up to 10 s old', () => {
		expect(MAX_FIX_AGE).toBe(10_000);
		expect(usable(fix(5, 0), 10_000)).toBe(true);
		expect(usable(fix(5, 0), 10_100)).toBe(false);
	});

	it('takes another accuracy limit (the lookup)', () => {
		expect(usable(fix(45, 0), 0, 50)).toBe(true);
		expect(usable(fix(55, 0), 0, 50)).toBe(false);
	});

	it('refuses a fix without an accuracy', () => {
		expect(usable(fix(NaN, 0), 0)).toBe(false);
	});
});

describe('addFix', () => {
	it('starts a track with the first fix', () => {
		const track = addFix([], { point: START, time: 1 });
		expect(track).toEqual([{ point: START, pinned: false, time: 1 }]);
	});

	it('adds a fix 5 m from the last point, not one 4 m away', () => {
		const first = addFix([], { point: START, time: 0 });
		expect(TRACK_SPACING).toBe(5);
		expect(addFix(first, { point: moved(START, 4), time: 1 })).toBe(first);
		const added = addFix(first, { point: moved(START, 5), time: 1 });
		expect(added).toHaveLength(2);
		expect(added[1].pinned).toBe(false);
	});

	it('always adds a manual point, pinned', () => {
		const first = addFix([], { point: START, time: 0 });
		const track = addFix(first, { point: moved(START, 1), time: 1 }, { manual: true });
		expect(track).toHaveLength(2);
		expect(track[1].pinned).toBe(true);
	});

	it('spaces the next automatic point from a manual one', () => {
		let track = addFix([], { point: START, time: 0 });
		track = addFix(track, { point: moved(START, 3), time: 1 }, { manual: true });
		// 6 m from the start but only 3 m from the manual point.
		expect(addFix(track, { point: moved(START, 6), time: 2 })).toBe(track);
		expect(addFix(track, { point: moved(START, 8), time: 2 })).toHaveLength(3);
	});
});

describe('trackLength', () => {
	it('sums the segments', () => {
		let track = addFix([], { point: START, time: 0 });
		track = addFix(track, { point: moved(START, 30), time: 1 });
		track = addFix(track, { point: moved(START, 30, 40), time: 2 });
		expect(trackLength(track)).toBeCloseTo(70, 1);
		expect(trackLength([])).toBe(0);
	});
});

describe('simplify', () => {
	it('drops the middle of a straight line and keeps the ends', () => {
		const line = Array.from({ length: 20 }, (_, i) => moved(START, i * 5));
		expect(simplify(line, 1)).toEqual([line[0], line[19]]);
	});

	it('keeps a corner', () => {
		const line = [
			START,
			moved(START, 25),
			moved(START, 50),
			moved(START, 50, 25),
			moved(START, 50, 50)
		];
		expect(simplify(line, 1)).toEqual([line[0], line[2], line[4]]);
	});

	it('drops a wobble under the tolerance and keeps one over it', () => {
		const line = [START, moved(START, 20, 0.8), moved(START, 40)];
		expect(simplify(line, 1)).toHaveLength(2);
		expect(simplify([START, moved(START, 20, 1.5), moved(START, 40)], 1)).toHaveLength(3);
	});

	it('keeps up to two points as they are', () => {
		expect(simplify([START], 1)).toEqual([START]);
		expect(simplify([], 1)).toEqual([]);
	});
});

describe('simplifyTrack', () => {
	/** A zigzag of `n` points, `amplitude` metres either side of a line going east. */
	function zigzag(n: number, amplitude: number): TrackPoint[] {
		return Array.from({ length: n }, (_, i) => ({
			point: moved(START, i * 5, i % 2 === 0 ? amplitude : -amplitude),
			pinned: false,
			time: i * 1000
		}));
	}

	it('brings a 5000-point zigzag down to 100 points', () => {
		const track = zigzag(5000, 3);
		const line = simplifyTrack(track, MAX_LINE_POINTS);
		expect(line.length).toBeLessThanOrEqual(MAX_LINE_POINTS);
		expect(line[0]).toEqual(track[0].point);
		expect(line.at(-1)).toEqual(track[4999].point);
	});

	it('keeps every pinned point, whatever the tolerance', () => {
		const track = zigzag(5000, 3);
		const pinned = [7, 1234, 2500, 2501, 4998];
		for (const i of pinned) track[i] = { ...track[i], pinned: true };
		const line = simplifyTrack(track, MAX_LINE_POINTS);
		expect(line.length).toBeLessThanOrEqual(MAX_LINE_POINTS);
		for (const i of pinned) expect(line).toContainEqual(track[i].point);
	});

	it('keeps the points in walking order', () => {
		const track = zigzag(500, 3);
		track[100] = { ...track[100], pinned: true };
		const line = simplifyTrack(track, 10);
		const order = line.map((p) => points(track).findIndex((q) => q[0] === p[0] && q[1] === p[1]));
		expect(order).toEqual([...order].sort((a, b) => a - b));
	});

	it('simplifies at 1 m even when the track already fits', () => {
		const track: TrackPoint[] = [0, 5, 10, 15].map((east, i) => ({
			point: moved(START, east, i === 2 ? 0.3 : 0),
			pinned: false,
			time: i
		}));
		expect(simplifyTrack(track, MAX_LINE_POINTS)).toEqual([track[0].point, track[3].point]);
	});

	it('gives the anchors when they alone are too many', () => {
		const track = zigzag(50, 3).map((p) => ({ ...p, pinned: true }));
		expect(simplifyTrack(track, 10)).toHaveLength(50);
	});

	it('handles short tracks', () => {
		expect(simplifyTrack([], 100)).toEqual([]);
		const one = zigzag(1, 0);
		expect(simplifyTrack(one, 100)).toEqual([one[0].point]);
	});

	it('measures a little shorter than the raw zigzag', () => {
		const track = zigzag(200, 2);
		const line = simplifyTrack(track, MAX_LINE_POINTS);
		const length = line.slice(1).reduce((sum, p, i) => sum + distanceMeters(line[i], p), 0);
		expect(length).toBeLessThan(trackLength(track));
	});
});
