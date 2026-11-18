import { describe, expect, it } from 'vitest';
import {
	areaSquareMeters,
	crossesOutline,
	distanceMeters,
	formatArea,
	formatDistance,
	makeArea,
	movePoint,
	outlinesOf,
	selfCrosses,
	sideLengths,
	snap,
	type LonLat,
	type Outline,
	type Sketch
} from './measure';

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

describe('movePoint', () => {
	const line = { id: 1, from: SW, to: SE, meters: distanceMeters(SW, SE) };
	const square = makeArea(2, [SW, SE, NE, NW]);
	const sketch: Sketch = {
		measurements: [line],
		measureStart: NW,
		areas: [square],
		areaPoints: [SW, SE, NE]
	};

	it("moves a line's end and measures it again", () => {
		const moved = movePoint(sketch, { kind: 'line', id: 1, end: 'to' }, NW);
		expect(moved?.valid).toBe(true);
		expect(moved?.sketch.measurements[0]).toEqual({
			id: 1,
			from: SW,
			to: NW,
			meters: distanceMeters(SW, NW)
		});
		expect(moved?.sketch.areas).toBe(sketch.areas);
	});

	it('moves the first point of the line being drawn', () => {
		const moved = movePoint(sketch, { kind: 'start' }, SE);
		expect(moved?.sketch.measureStart).toEqual(SE);
		expect(movePoint({ ...sketch, measureStart: null }, { kind: 'start' }, SE)).toBeNull();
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

	it('is null for a point that is not there', () => {
		expect(movePoint(sketch, { kind: 'line', id: 9, end: 'from' }, NW)).toBeNull();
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
