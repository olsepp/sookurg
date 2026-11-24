import { fromLonLat } from 'ol/proj';
import { describe, expect, it } from 'vitest';
import {
	areaSquareMeters,
	closeAlong,
	crossesOutline,
	distanceMeters,
	formatArea,
	formatDistance,
	makeArea,
	makeBorderArea,
	makeLine,
	movePoint,
	outlinesOf,
	selfCrosses,
	sideLengths,
	snap,
	type BorderPosition,
	type LonLat,
	type Outline,
	type Sketch
} from './measure';
import type { MapNote } from './notes';

describe('distanceMeters', () => {
	it('measures on the ground, not on the Web Mercator view', () => {
		// 0.01° of latitude is about 1112 m anywhere; on the view it would look ~1.9 times longer.
		expect(distanceMeters([26, 58], [26, 58.01])).toBeCloseTo(1112, 0);
		// 0.01° of longitude shrinks with the latitude: cos(58°) × 1112 m.
		expect(distanceMeters([26, 58], [26.01, 58])).toBeCloseTo(589, 0);
	});

	it('is zero for the same point', () => {
		expect(distanceMeters([24.7, 59.4], [24.7, 59.4])).toBe(0);
	});
});

describe('formatDistance', () => {
	it('shows whole metres', () => {
		expect(formatDistance(0, 'm')).toBe('0 m');
		expect(formatDistance(87.4, 'm')).toBe('87 m');
		expect(formatDistance(1234.5, 'm')).toBe('1235 m');
		// Estonian groups thousands from five digits up, with a no-break space.
		expect(formatDistance(12345, 'm')).toBe('12 345 m');
	});

	it('shows kilometres with two decimals and a decimal comma', () => {
		expect(formatDistance(1234.5, 'km')).toBe('1,23 km');
		expect(formatDistance(50, 'km')).toBe('0,05 km');
		expect(formatDistance(160000, 'km')).toBe('160,00 km');
	});

	it('shows metres when areas are in hectares', () => {
		expect(formatDistance(1234.5, 'ha')).toBe('1235 m');
	});
});

// A square of about 589 m × 1112 m, corners counter-clockwise.
const SW: LonLat = [26, 58];
const SE: LonLat = [26.01, 58];
const NE: LonLat = [26.01, 58.01];
const NW: LonLat = [26, 58.01];

describe('sideLengths', () => {
	it('measures every side, the closing one last', () => {
		expect(sideLengths([SW, SE, NE, NW]).map(Math.round)).toEqual([589, 1112, 589, 1112]);
		expect(sideLengths([SW, SE, NE])[2]).toBeCloseTo(distanceMeters(NE, SW), 6);
	});
});

describe('areaSquareMeters', () => {
	it('measures on the ground, in either direction', () => {
		expect(areaSquareMeters([SW, SE, NE, NW]) / (589 * 1112)).toBeCloseTo(1, 2);
		expect(areaSquareMeters([NW, NE, SE, SW])).toBeCloseTo(areaSquareMeters([SW, SE, NE, NW]), 3);
		expect(areaSquareMeters([SW, SE, NE]) / ((589 * 1112) / 2)).toBeCloseTo(1, 2);
	});

	it('is zero for fewer than three points', () => {
		expect(areaSquareMeters([SW, SE])).toBe(0);
	});
});

describe('crossesOutline', () => {
	it('lets an outline go on without crossing', () => {
		expect(crossesOutline([], SW)).toBe(false);
		expect(crossesOutline([SW], NE)).toBe(false);
		expect(crossesOutline([SW, SE, NE], NW)).toBe(false);
	});

	it('finds a side that crosses an earlier one', () => {
		// SE -> NW crosses SW -> NE: a figure 8.
		expect(crossesOutline([SW, NE, SE], NW)).toBe(true);
	});

	it('finds a side that ends on an earlier one', () => {
		expect(crossesOutline([SW, SE, NE], [26.005, 58])).toBe(true);
	});

	it('lets the closing side touch the first side at the first point', () => {
		expect(crossesOutline([SW, SE, NE, NW], SW)).toBe(false);
		expect(crossesOutline([SW, SE, NE], SW)).toBe(false);
	});

	it('finds a closing side that crosses another', () => {
		// NE -> SW crosses SE -> NW.
		expect(crossesOutline([SW, SE, NW, NE], SW)).toBe(true);
	});
});

describe('formatArea', () => {
	it('shows whole square metres', () => {
		expect(formatArea(87.4, 'm')).toBe('87 m²');
		expect(formatArea(12345, 'm')).toBe('12 345 m²'); // a no-break space
	});

	it('shows hectares and square kilometres with two decimals', () => {
		expect(formatArea(12345, 'ha')).toBe('1,23 ha');
		expect(formatArea(12345, 'km')).toBe('0,01 km²');
		expect(formatArea(2_500_000, 'km')).toBe('2,50 km²');
	});
});

describe('selfCrosses', () => {
	it('accepts a closed outline whose sides only meet their neighbours', () => {
		expect(selfCrosses([SW, SE, NE, NW], true)).toBe(false);
		expect(selfCrosses([SW, SE, NE], true)).toBe(false);
	});

	it('finds crossing sides in a closed outline, the closing side included', () => {
		// SE -> NW crosses NE -> SW (the closing side).
		expect(selfCrosses([SW, SE, NW, NE], true)).toBe(true);
	});

	it('leaves out the closing side of an open outline', () => {
		expect(selfCrosses([SW, SE, NW, NE], false)).toBe(false);
		// The sides SW -> NE, NE -> SE, SE -> NW: the two diagonals cross.
		expect(selfCrosses([SW, NE, SE, NW], false)).toBe(true);
		expect(selfCrosses([SW, SE], false)).toBe(false);
	});
});

describe('makeArea', () => {
	it('measures the sides and the area', () => {
		const area = makeArea(7, [SW, SE, NE, NW]);
		expect(area.id).toBe(7);
		expect(area.sides).toEqual(sideLengths([SW, SE, NE, NW]));
		expect(area.squareMeters).toBe(areaSquareMeters([SW, SE, NE, NW]));
	});
});

describe('makeLine', () => {
	it('measures a straight line: one segment, which is the total', () => {
		const line = makeLine(3, [SW, SE]);
		expect(line).toEqual({
			id: 3,
			points: [SW, SE],
			segments: [distanceMeters(SW, SE)],
			meters: distanceMeters(SW, SE)
		});
	});

	it('measures a line through 4 points: each segment and their sum', () => {
		const points = [SW, SE, NE, NW];
		const line = makeLine(4, points);
		const segments = [distanceMeters(SW, SE), distanceMeters(SE, NE), distanceMeters(NE, NW)];
		expect(line.points).toEqual(points);
		expect(line.points).not.toBe(points);
		expect(line.segments).toEqual(segments);
		expect(line.meters).toBeCloseTo(segments[0] + segments[1] + segments[2], 9);
	});
});

describe('movePoint', () => {
	const line = makeLine(1, [SW, SE]);
	const path = makeLine(5, [SW, SE, NE, NW]);
	const square = makeArea(2, [SW, SE, NE, NW]);
	const note: MapNote = {
		id: 3,
		point: SW,
		text: 'tormimurd',
		created: '2026-11-24T09:12:03.512Z',
		edited: '2026-11-25T14:40:51.008Z'
	};
	const other: MapNote = { ...note, id: 4, point: NE, edited: null };
	const sketch: Sketch = {
		measurements: [line, path],
		linePoints: [NW, NE],
		areas: [square],
		areaPoints: [SW, SE, NE],
		notes: [note, other]
	};

	it("moves a straight line's end and measures it again", () => {
		const moved = movePoint(sketch, { kind: 'line', id: 1, index: 1 }, NW);
		expect(moved?.valid).toBe(true);
		expect(moved?.sketch.measurements[0]).toEqual(makeLine(1, [SW, NW]));
		expect(moved?.sketch.measurements[1]).toBe(path);
		expect(moved?.sketch.areas).toBe(sketch.areas);
	});

	it.each([
		['the first', 0, [NE, SE, NE, NW]],
		['a middle', 2, [SW, SE, SW, NW]],
		['the last', 3, [SW, SE, NE, SE]]
	] as const)('moves %s point of a line through 4 points, always valid', (_, index, points) => {
		// Moved onto other points: the line then crosses or touches itself, which is allowed.
		const moved = movePoint(sketch, { kind: 'line', id: 5, index }, points[index]);
		expect(moved?.valid).toBe(true);
		expect(moved?.sketch.measurements[1]).toEqual(makeLine(5, [...points]));
		expect(moved?.sketch.measurements[0]).toBe(line);
	});

	it('moves a point of the line being drawn, always valid', () => {
		const moved = movePoint(sketch, { kind: 'lineDrawing', index: 1 }, SE);
		expect(moved?.valid).toBe(true);
		expect(moved?.sketch.linePoints).toEqual([NW, SE]);
		expect(moved?.sketch.measurements).toBe(sketch.measurements);
		expect(
			movePoint({ ...sketch, linePoints: [] }, { kind: 'lineDrawing', index: 0 }, SE)
		).toBeNull();
	});

	it("moves an area's corner and measures the area again", () => {
		const corner: LonLat = [26.02, 58.02];
		const moved = movePoint(sketch, { kind: 'area', id: 2, index: 2 }, corner);
		expect(moved?.valid).toBe(true);
		expect(moved?.sketch.areas[0]).toEqual(makeArea(2, [SW, SE, corner, NW]));
		expect(moved!.sketch.areas[0].squareMeters).toBeGreaterThan(square.squareMeters);
	});

	it('shows a corner moved across another side, but marks it invalid', () => {
		// SW above the north side: the new first side, to SE, crosses NE -> NW.
		const corner: LonLat = [26.005, 58.02];
		const crossing = movePoint(sketch, { kind: 'area', id: 2, index: 0 }, corner);
		expect(crossing?.valid).toBe(false);
		expect(crossing?.sketch.areas[0].points[0]).toEqual(corner);
	});

	it('checks the area being drawn as an open outline', () => {
		// SW, NW, NE: two sides that only meet at NW.
		expect(movePoint(sketch, { kind: 'drawing', index: 1 }, NW)?.valid).toBe(true);
		// SW, SE, NE, then the last point below the south side: NE -> it crosses SW -> SE.
		const four = { ...sketch, areaPoints: [SW, SE, NE, NW] };
		expect(movePoint(four, { kind: 'drawing', index: 3 }, [26.005, 57.99])?.valid).toBe(false);
	});

	it('moves a note, keeping its text and dates, always valid', () => {
		const moved = movePoint(sketch, { kind: 'note', id: 3 }, NW);
		expect(moved?.valid).toBe(true);
		expect(moved?.sketch.notes).toEqual([{ ...note, point: NW }, other]);
		expect(moved?.sketch.notes[1]).toBe(other);
		expect(moved?.sketch.measurements).toBe(sketch.measurements);
		expect(moved?.sketch.areas).toBe(sketch.areas);
		expect(sketch.notes[0].point).toEqual(SW); // the old sketch is unchanged
	});

	it('is null for a point that is not there', () => {
		expect(movePoint(sketch, { kind: 'note', id: 9 }, NW)).toBeNull();
		expect(movePoint({ ...sketch, notes: [] }, { kind: 'note', id: 3 }, NW)).toBeNull();
		expect(movePoint(sketch, { kind: 'line', id: 9, index: 0 }, NW)).toBeNull();
		expect(movePoint(sketch, { kind: 'line', id: 1, index: 2 }, NW)).toBeNull();
		expect(movePoint(sketch, { kind: 'lineDrawing', index: 2 }, NW)).toBeNull();
		expect(movePoint(sketch, { kind: 'area', id: 2, index: 4 }, NW)).toBeNull();
		expect(movePoint(sketch, { kind: 'drawing', index: 3 }, NW)).toBeNull();
	});
});

/** A closed square ring on the view, corner `[x, y]`, side `size`, counter-clockwise. */
function squareRing(x: number, y: number, size: number): number[][] {
	return [
		[x, y],
		[x + size, y],
		[x + size, y + size],
		[x, y + size],
		[x, y]
	];
}

function polygon(...rings: number[][][]) {
	return { type: 'Polygon', coordinates: rings };
}

const UNIT = { kind: 'unit', cadastralId: '81501:004:0038' } as const;

describe('outlinesOf', () => {
	it("gives a unit's ring its key, name and area", () => {
		const [outline, ...rest] = outlinesOf(UNIT, polygon(squareRing(0, 0, 100)));
		expect(rest).toEqual([]);
		expect(outline).toEqual({
			key: 'unit:81501:004:0038#0.0',
			name: 'katastriüksus 81501:004:0038',
			ring: squareRing(0, 0, 100),
			area: 10_000
		});
	});

	it('names the kinnistu and the stands', () => {
		const ring = polygon(squareRing(0, 0, 10));
		expect(outlinesOf({ kind: 'property' }, ring).map(({ key, name }) => [key, name])).toEqual([
			['property#0.0', 'kinnistu']
		]);
		const stand = { kind: 'stand', cadastralId: '81501:004:0038', stand: '14' } as const;
		expect(outlinesOf(stand, ring).map(({ key, name }) => [key, name])).toEqual([
			['stand:81501:004:0038/14#0.0', 'eraldis 14']
		]);
	});

	it('gives every part of a MultiPolygon and every hole a ring of its own', () => {
		const geometry = {
			type: 'MultiPolygon',
			coordinates: [[squareRing(0, 0, 100), squareRing(40, 40, 20)], [squareRing(200, 0, 50)]]
		};
		const outlines = outlinesOf(UNIT, geometry);
		expect(outlines.map(({ key, area }) => [key, area])).toEqual([
			['unit:81501:004:0038#0.0', 10_000],
			['unit:81501:004:0038#0.1', 400], // the hole: the area it encloses
			['unit:81501:004:0038#1.0', 2_500]
		]);
	});

	it('closes an open ring and skips what is not a polygon', () => {
		const open = squareRing(0, 0, 10).slice(0, 4);
		expect(outlinesOf(UNIT, polygon(open))[0].ring).toEqual(squareRing(0, 0, 10));
		expect(outlinesOf(UNIT, { type: 'Point', coordinates: [0, 0] })).toEqual([]);
		expect(outlinesOf(UNIT, null)).toEqual([]);
		expect(
			outlinesOf(
				UNIT,
				polygon([
					[0, 0],
					[1, 1],
					[0, 0]
				])
			)
		).toEqual([]);
	});

	it('gives the highlighted stand and the same stand of the stands layer one key', () => {
		const ring = polygon(squareRing(0, 0, 10));
		const owner = { kind: 'stand', cadastralId: '81501:004:0038', stand: '14' } as const;
		const fromStands = outlinesOf(owner, ring);
		const fromHighlight = outlinesOf({ ...owner }, ring);
		expect(fromHighlight[0].key).toBe(fromStands[0].key);
		// Both near the pointer: the point lies on that stand once.
		const snapped = snap([0.5, 3], [...fromStands, ...fromHighlight], 2);
		expect(snapped?.on).toEqual([{ key: fromStands[0].key, edge: 3, fraction: 0.7 }]);
	});
});

describe('snap', () => {
	const unit = outlinesOf(UNIT, polygon(squareRing(0, 0, 100)));

	it('moves the point onto a corner, even past a nearer point on an edge', () => {
		// 2 from the south edge, about 6.3 from the corner (0, 0).
		const snapped = snap([6, 2], unit, 10);
		expect(snapped).toEqual({
			point: [0, 0],
			corner: true,
			on: [{ key: 'unit:81501:004:0038#0.0', edge: 0, fraction: 0 }]
		});
	});

	it('takes the nearest corner', () => {
		expect(snap([97, 95], unit, 10)?.point).toEqual([100, 100]);
	});

	it('moves the point onto the nearest edge when no corner is near', () => {
		const snapped = snap([30, 4], unit, 10);
		expect(snapped?.corner).toBe(false);
		expect(snapped?.point).toEqual([30, 0]);
		expect(snapped?.on).toEqual([{ key: 'unit:81501:004:0038#0.0', edge: 0, fraction: 0.3 }]);
		// The east edge, corner 1 to corner 2.
		expect(snap([103, 25], unit, 10)?.on).toEqual([
			{ key: 'unit:81501:004:0038#0.0', edge: 1, fraction: 0.25 }
		]);
	});

	it('gives the corner the edge that starts there, the last corner included', () => {
		expect(snap([101, 99], unit, 5)?.on[0]).toMatchObject({ edge: 2, fraction: 0 });
		expect(snap([-1, 99], unit, 5)?.on[0]).toMatchObject({ edge: 3, fraction: 0 });
	});

	it('leaves a point outside the tolerance where it is', () => {
		expect(snap([50, 10.01], unit, 10)).toBeNull();
		expect(snap([50, 10], unit, 10)?.point).toEqual([50, 0]);
	});

	it('has nothing to snap to without outlines', () => {
		expect(snap([0, 0], [], 10)).toBeNull();
	});

	it('lists every outline a shared corner lies on', () => {
		// The unit's south-west corner is the kinnistu's corner and a corner of a stand.
		const property = outlinesOf({ kind: 'property' }, polygon(squareRing(0, 0, 200)));
		const stand = outlinesOf(
			{ kind: 'stand', cadastralId: '81501:004:0038', stand: '3' },
			polygon(squareRing(0, 0, 40))
		);
		const other = outlinesOf(
			{ kind: 'stand', cadastralId: '81501:004:0038', stand: '4' },
			polygon(squareRing(60, 0, 40))
		);
		const outlines: Outline[] = [...unit, ...property, ...stand, ...other];
		expect(snap([3, -2], outlines, 10)?.on).toEqual([
			{ key: 'unit:81501:004:0038#0.0', edge: 0, fraction: 0 },
			{ key: 'property#0.0', edge: 0, fraction: 0 },
			{ key: 'stand:81501:004:0038/3#0.0', edge: 0, fraction: 0 }
		]);
		// On the unit's south edge, inside stand 4's south edge and inside the kinnistu's.
		expect(snap([70, 3], outlines, 5)?.on).toEqual([
			{ key: 'unit:81501:004:0038#0.0', edge: 0, fraction: 0.7 },
			{ key: 'property#0.0', edge: 0, fraction: 0.35 },
			{ key: 'stand:81501:004:0038/4#0.0', edge: 0, fraction: 0.25 }
		]);
	});

	it('counts a point within 0.1 view units as lying on an outline', () => {
		const near = outlinesOf({ kind: 'property' }, polygon(squareRing(0, 0.05, 100)));
		const far = outlinesOf(
			{ kind: 'stand', cadastralId: '81501:004:0038', stand: '1' },
			polygon(squareRing(0, -0.2, 100))
		);
		const keys = snap([50, 1], [...unit, ...near, ...far], 10)?.on.map(({ key }) => key);
		expect(keys).toContain('property#0.0');
		expect(keys).not.toContain('stand:81501:004:0038/1#0.0');
	});

	it("snaps to a hole's ring, which has a key of its own", () => {
		const withHole = outlinesOf(UNIT, polygon(squareRing(0, 0, 100), squareRing(40, 40, 20)));
		const snapped = snap([50, 38], withHole, 5);
		expect(snapped?.point).toEqual([50, 40]);
		expect(snapped?.on).toEqual([{ key: 'unit:81501:004:0038#0.1', edge: 0, fraction: 0.5 }]);
	});
});

// Border areas (spec 10 §6.4, §6.5), on the square SW, SE, NE, NW as a view ring: edge 0 is
// the south side, 1 the east, 2 the north, 3 the west.
const RING = [SW, SE, NE, NW, SW].map((p) => fromLonLat(p));
const STAND: Outline = {
	key: 'stand:81501:004:0038/1#0.0',
	name: 'eraldis 1',
	ring: RING,
	area: 1
};
const WHOLE = areaSquareMeters([SW, SE, NE, NW]);
/** On the south side, its middle. */
const S: LonLat = [26.005, 58];
/** On the north side, its middle. */
const N: LonLat = [26.005, 58.01];
/** Inside, west of the middle. */
const M: LonLat = [26.003, 58.005];

/** Where `point`, lying on `outline`, lies on it. */
function on(point: LonLat, outline: Outline = STAND): BorderPosition {
	return snap(fromLonLat(point), [outline], 1)!.on[0];
}

/** `points` rounded, to compare corners that went to the view and back. */
function rounded(points: readonly LonLat[]): number[][] {
	return points.map((point) => point.map((x) => Math.round(x * 1e9) / 1e9));
}

describe('closeAlong', () => {
	it('cuts the ring in two halves with a straight line, one each way round', () => {
		const [first, second] = closeAlong([S, N], RING, on(S), on(N));
		expect(first.valid).toBe(true);
		expect(second.valid).toBe(true);
		expect(first.squareMeters / (WHOLE / 2)).toBeCloseTo(1, 6);
		expect((first.squareMeters + second.squareMeters) / WHOLE).toBeCloseTo(1, 9);
		const shapes = [first, second].map((side) => [side.direction, rounded(side.points)]);
		expect(shapes).toContainEqual(['forward', rounded([S, N, NW, SW])]);
		expect(shapes).toContainEqual(['backward', rounded([S, N, NE, SE])]);
	});

	it('cuts with a bend, the larger side first', () => {
		const [first, second] = closeAlong([S, M, N], RING, on(S), on(N));
		expect(rounded(first.points)).toEqual(rounded([S, M, N, NE, SE]));
		expect(rounded(second.points)).toEqual(rounded([S, M, N, NW, SW]));
		expect(first.squareMeters).toBeGreaterThan(second.squareMeters);
		expect((first.squareMeters + second.squareMeters) / WHOLE).toBeCloseTo(1, 9);
		expect(first.valid && second.valid).toBe(true);
	});

	it('closes a line with both ends on the same edge', () => {
		const S2: LonLat = [26.008, 58];
		const bump: LonLat = [26.006, 58.003];
		const [rest, inside] = closeAlong([S, bump, S2], RING, on(S), on(S2));
		// The bump goes back along the edge, past no corner; the rest round all four.
		expect(rounded(inside.points)).toEqual(rounded([S, bump, S2]));
		expect(rounded(rest.points)).toEqual(rounded([S, bump, S2, SE, NE, NW, SW]));
		expect((rest.squareMeters + inside.squareMeters) / WHOLE).toBeCloseTo(1, 9);
		expect(rest.valid && inside.valid).toBe(true);
	});

	it('closes a line whose ends are on corners', () => {
		expect(on(SW)).toMatchObject({ edge: 0, fraction: 0 });
		const [first, second] = closeAlong([SW, NE], RING, on(SW), on(NE));
		const shapes = [first, second].map((side) => rounded(side.points));
		expect(shapes).toContainEqual(rounded([SW, NE, NW]));
		expect(shapes).toContainEqual(rounded([SW, NE, SE]));
		expect(first.squareMeters / (WHOLE / 2)).toBeCloseTo(1, 6);
		expect(first.valid && second.valid).toBe(true);
	});

	it("closes along a hole's ring", () => {
		const hole = [
			[26.004, 58.004],
			[26.006, 58.004],
			[26.006, 58.006],
			[26.004, 58.006],
			[26.004, 58.004]
		].map((p) => fromLonLat(p));
		const outline = outlinesOf(
			{ kind: 'stand', cadastralId: '81501:004:0038', stand: '1' },
			{ type: 'Polygon', coordinates: [RING, hole] }
		)[1];
		expect(outline.key).toBe('stand:81501:004:0038/1#0.1');
		// From the hole's south side, round its south-east corner, to its east side.
		const from: LonLat = [26.005, 58.004];
		const to: LonLat = [26.006, 58.005];
		const line: LonLat[] = [from, [26.005, 58.002], [26.008, 58.002], to];
		const [first, second] = closeAlong(line, outline.ring, on(from, outline), on(to, outline));
		expect(first.valid && second.valid).toBe(true);
		const holeArea = areaSquareMeters([
			[26.004, 58.004],
			[26.006, 58.004],
			[26.006, 58.006],
			[26.004, 58.006]
		]);
		expect((first.squareMeters - second.squareMeters) / holeArea).toBeCloseTo(1, 6);
	});

	it('closes a line drawn outside the ring: one side holds the whole ring', () => {
		const E: LonLat = [26.01, 58.005];
		const line: LonLat[] = [S, [26.005, 57.99], [26.015, 57.99], [26.015, 58.005], E];
		const [outer, inner] = closeAlong(line, RING, on(S), on(E));
		expect(outer.valid && inner.valid).toBe(true);
		expect(rounded(inner.points)).toEqual(rounded([...line, SE]));
		expect((outer.squareMeters - inner.squareMeters) / WHOLE).toBeCloseTo(1, 6);
	});

	it('makes both sides invalid when the line crosses the ring between its ends', () => {
		// Out through the east side and back in through it.
		const [first, second] = closeAlong([S, [26.015, 58.005], N], RING, on(S), on(N));
		expect(first.valid).toBe(false);
		expect(second.valid).toBe(false);
	});

	it('makes both sides invalid when the line crosses itself', () => {
		const line: LonLat[] = [S, [26.005, 58.008], [26.008, 58.004], [26.002, 58.004], N];
		const sides = closeAlong(line, RING, on(S), on(N));
		expect(sides.map((side) => side.valid)).toEqual([false, false]);
	});
});

describe('makeBorderArea', () => {
	it('closes the drawn points along the ring and labels only the drawn sides', () => {
		const border = {
			name: 'eraldis 1',
			ring: RING,
			direction: 'forward',
			start: on(S),
			end: on(N)
		};
		const area = makeBorderArea(4, [S, M, N], { ...border, direction: 'forward' });
		expect(rounded(area.points)).toEqual(rounded([S, M, N, NW, SW]));
		expect(area.sides).toEqual([distanceMeters(S, M), distanceMeters(M, N)]);
		expect(area.squareMeters).toBe(areaSquareMeters(area.points));
		expect(area.border).toMatchObject({ name: 'eraldis 1', direction: 'forward', drawn: 3 });
		expect(area.border?.ring).toBe(RING);
	});
});

describe('movePoint on border areas', () => {
	const border = { name: 'eraldis 1', ring: RING, start: on(S), end: on(N) };
	const area = makeBorderArea(4, [S, M, N], { ...border, direction: 'forward' });
	const sketch: Sketch = {
		measurements: [],
		linePoints: [],
		areas: [area],
		areaPoints: [],
		notes: []
	};

	it('slides an end along the ring, however far from it it is dragged', () => {
		// Far east of the ring: the end goes onto the east side, at the same latitude.
		const moved = movePoint(sketch, { kind: 'border', id: 4, index: 2 }, [26.03, 58.007]);
		expect(moved?.valid).toBe(true);
		const [after] = moved!.sketch.areas;
		expect(after.points[2][0]).toBeCloseTo(26.01, 9);
		expect(after.points[2][1]).toBeCloseTo(58.007, 9);
		expect(after.border?.end).toMatchObject({ key: STAND.key, edge: 1 });
		// Round the north-east corner now too.
		expect(rounded(after.points)).toEqual(rounded([S, M, after.points[2], NE, NW, SW]));
		expect(after.squareMeters).toBeGreaterThan(area.squareMeters);

		const first = movePoint(sketch, { kind: 'border', id: 4, index: 0 }, [26.002, 57.9]);
		expect(rounded([first!.sketch.areas[0].points[0]])).toEqual(rounded([[26.002, 58]]));
		expect(first!.sketch.areas[0].border?.start).toMatchObject({ edge: 0 });
	});

	it('moves a drawn corner freely and closes the area again', () => {
		const corner: LonLat = [26.001, 58.006];
		const moved = movePoint(sketch, { kind: 'border', id: 4, index: 1 }, corner);
		expect(moved?.valid).toBe(true);
		expect(moved!.sketch.areas[0].points[1]).toEqual(corner);
		expect(moved!.sketch.areas[0].squareMeters).toBeLessThan(area.squareMeters);
		expect(moved!.sketch.areas[0].sides[0]).toBe(distanceMeters(S, corner));
	});

	it('marks a move that makes the line cross the ring invalid, but shows it', () => {
		const outside: LonLat = [26.02, 58.005];
		const moved = movePoint(sketch, { kind: 'border', id: 4, index: 1 }, outside);
		expect(moved?.valid).toBe(false);
		expect(moved!.sketch.areas[0].points[1]).toEqual(outside);
	});

	it('takes the ring the other way round when the ends slide past each other', () => {
		const S2: LonLat = [26.008, 58];
		const bump: LonLat = [26.006, 58.003];
		const small = makeBorderArea(5, [S, bump, S2], {
			...border,
			end: on(S2),
			direction: 'backward'
		});
		expect(small.points).toHaveLength(3);
		const bumped: Sketch = { ...sketch, areas: [small] };
		// The last point slides along the south side to west of the first.
		const moved = movePoint(bumped, { kind: 'border', id: 5, index: 2 }, [26.003, 57.995]);
		expect(moved?.valid).toBe(true);
		const [after] = moved!.sketch.areas;
		expect(rounded(after.points)).toEqual(rounded([S, bump, [26.003, 58], SW, NW, NE, SE]));
		expect(after.squareMeters).toBeGreaterThan(WHOLE / 2);
	});

	it("has no handle for the outline's corners, and is null for a point that is not there", () => {
		expect(movePoint(sketch, { kind: 'area', id: 4, index: 3 }, M)).toBeNull();
		expect(movePoint(sketch, { kind: 'border', id: 4, index: 3 }, M)).toBeNull();
		expect(movePoint(sketch, { kind: 'border', id: 9, index: 0 }, M)).toBeNull();
		const ordinary: Sketch = { ...sketch, areas: [makeArea(6, [SW, SE, NE])] };
		expect(movePoint(ordinary, { kind: 'border', id: 6, index: 0 }, M)).toBeNull();
	});
});
