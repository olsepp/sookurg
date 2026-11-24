import { fromLonLat } from 'ol/proj';
import { describe, expect, it } from 'vitest';
import {
	closeAlong,
	makeArea,
	makeBorderArea,
	makeLine,
	MAX_LINE_POINTS,
	movePoint,
	outlinesOf,
	snap,
	type AreaMeasurement,
	type LonLat,
	type Measurement
} from './measure';
import { MAX_NOTES, type MapNote } from './notes';
import { fromSaved, toSaved, type SavedMeasurements } from './saved';

const SCOPE = 'ky:21401:001:0123';

// A stand of about 589 m × 1112 m, as a closed ring on the view.
const [STAND] = outlinesOf(
	{ kind: 'stand', cadastralId: '21401:001:0123', stand: '14' },
	{
		type: 'Polygon',
		coordinates: [
			[
				[26, 58],
				[26.01, 58],
				[26.01, 58.01],
				[26, 58.01],
				[26, 58]
			].map((corner) => fromLonLat(corner))
		]
	}
);
// On the stand's south and north edges, and a corner inside it.
const S: LonLat = [26.005, 58];
const N: LonLat = [26.005, 58.01];
const M: LonLat = [26.004, 58.005];

const SQUARE: LonLat[] = [
	[26.1, 58],
	[26.11, 58],
	[26.11, 58.01],
	[26.1, 58.01]
];

/** Where `point` lies on the stand, as the panel's snap gives it. */
function on(point: LonLat) {
	return snap(fromLonLat(point), [STAND], 1)!.on[0];
}

function line(id: number, from: LonLat, to: LonLat): Measurement {
	return makeLine(id, [from, to]);
}

/** A line through 4 points, from S along the stand to N. */
const PATH: LonLat[] = [S, M, [26.006, 58.007], N];

/** A border area along the stand through `drawn` (first on S, last on N), the given side. */
function borderArea(id: number, drawn: LonLat[], side = 0): AreaMeasurement {
	const ring = STAND.ring.map((corner) => [...corner]);
	const start = on(drawn[0]);
	const end = on(drawn[drawn.length - 1]);
	const { direction } = closeAlong(drawn, ring, start, end)[side];
	return makeBorderArea(id, drawn, { name: 'eraldis 14', ring, direction, start, end });
}

const NOTE: MapNote = {
	id: 1,
	point: [26.0051234567891, 58.0041234567891],
	text: 'tormimurd, ~20 puud\nkevadel koristada',
	created: '2026-11-24T09:12:03.512Z',
	edited: '2026-11-25T14:40:51.008Z'
};
const PLAIN_NOTE: MapNote = { id: 2, point: M, text: 'kraav', created: NOTE.created, edited: null };

/** Counting ids from 100, as a fresh `MapState` wouldn't. */
function counter(from = 100) {
	let next = from;
	return () => next++;
}

/** Through JSON, as to the server and back. */
function roundTrip(saved: SavedMeasurements): unknown {
	return JSON.parse(JSON.stringify(saved));
}

/** Everything but the ids. */
function withoutIds<T extends { id: number }>(items: readonly T[]) {
	return items.map((item) => ({ ...item, id: undefined }));
}

describe('toSaved', () => {
	it('keeps only the geometry: line points, corners, a border area’s drawn points', () => {
		const border = borderArea(2, [S, M, N]);
		const lines = [line(1, S, N), makeLine(3, PATH)];
		const saved = toSaved(SCOPE, lines, [makeArea(1, SQUARE), border], [NOTE, PLAIN_NOTE]);
		expect(saved).toEqual({
			version: 3,
			scope: SCOPE,
			lines: [{ points: [S, N] }, { points: PATH }],
			areas: [
				{ points: SQUARE },
				{
					drawn: [S, M, N],
					border: {
						name: 'eraldis 14',
						ring: STAND.ring,
						direction: border.border!.direction,
						start: border.border!.start,
						end: border.border!.end
					}
				}
			],
			notes: [
				{ point: NOTE.point, text: NOTE.text, created: NOTE.created, edited: NOTE.edited },
				{ point: M, text: 'kraav', created: NOTE.created, edited: null }
			]
		});
		expect(border.points.length).toBeGreaterThan(3); // the ring's corners aren't stored
	});
});

describe('fromSaved', () => {
	it('rebuilds the same lengths and areas through JSON, border areas included', () => {
		const lines = [line(1, S, N), line(2, M, [26.2, 58.3]), makeLine(4, PATH)];
		// A border area whose end was dragged along the ring: an end between two corners.
		const dragged = movePoint(
			{
				measurements: [],
				linePoints: [],
				areas: [borderArea(3, [S, N], 1)],
				areaPoints: [],
				notes: []
			},
			{ kind: 'border', id: 3, index: 1 },
			[26.0037123456789, 58.0102]
		)!;
		expect(dragged.valid).toBe(true);
		const areas = [makeArea(1, SQUARE), borderArea(2, [S, M, N]), dragged.sketch.areas[0]];
		expect(areas[2].border!.end.fraction).not.toBe(0);

		const restored = fromSaved(roundTrip(toSaved(SCOPE, lines, areas, [])), counter())!;
		expect(withoutIds(restored.measurements)).toEqual(withoutIds(lines));
		expect(restored.measurements[2].segments).toEqual(lines[2].segments);
		expect(restored.measurements[2].meters).toBe(lines[2].meters);
		expect(withoutIds(restored.areas)).toEqual(withoutIds(areas));
	});

	it('rebuilds the notes through JSON: point, text with a line break, both dates', () => {
		const restored = fromSaved(roundTrip(toSaved(SCOPE, [], [], [NOTE, PLAIN_NOTE])), counter())!;
		expect(withoutIds(restored.notes)).toEqual(withoutIds([NOTE, PLAIN_NOTE]));
		expect(restored.notes[0].point).toEqual(NOTE.point);
	});

	it("reads the dates in the backend's forms, as UTC ISO strings", () => {
		const raw = {
			...toSaved(SCOPE, [], [], []),
			notes: [
				{ ...NOTE, created: '2026-11-24T09:12:03.512000Z', edited: '2026-11-25T16:40:51+02:00' },
				{ ...PLAIN_NOTE, created: '2026-11-24T09:12:03+00:00' }
			]
		};
		const restored = fromSaved(raw, counter())!;
		expect(restored.notes.map(({ created, edited }) => ({ created, edited }))).toEqual([
			{ created: '2026-11-24T09:12:03.512Z', edited: '2026-11-25T14:40:51.000Z' },
			{ created: '2026-11-24T09:12:03.000Z', edited: null }
		]);
	});

	it('reads version 1: lines as their ends, areas as before, no notes', () => {
		const current = toSaved(SCOPE, [], [makeArea(1, SQUARE), borderArea(2, [S, M, N])], []);
		const v1 = {
			...current,
			version: 1,
			notes: undefined,
			lines: [
				{ from: S, to: N },
				{ from: M, to: S }
			]
		};
		const restored = fromSaved(roundTrip(v1 as unknown as SavedMeasurements), counter())!;
		expect(withoutIds(restored.measurements)).toEqual(withoutIds([line(1, S, N), line(2, M, S)]));
		expect(withoutIds(restored.areas)).toEqual(withoutIds(fromSaved(current, counter())!.areas));
		expect(restored.areas).toHaveLength(2);
		expect(restored.notes).toEqual([]);
	});

	it('reads version 2: lines and areas, no notes', () => {
		const lines = [line(1, S, N), makeLine(2, PATH)];
		const areas = [makeArea(1, SQUARE), borderArea(2, [S, M, N])];
		const current = toSaved(SCOPE, lines, areas, [NOTE]);
		const v2 = { ...current, version: 2, notes: undefined };
		const restored = fromSaved(roundTrip(v2 as unknown as SavedMeasurements), counter())!;
		expect(withoutIds(restored.measurements)).toEqual(withoutIds(lines));
		expect(withoutIds(restored.areas)).toEqual(withoutIds(areas));
		expect(restored.notes).toEqual([]);
		// Notes in a version 2 object aren't read either.
		expect(fromSaved({ ...current, version: 2 }, counter())!.notes).toEqual([]);
	});

	it.each<[string, unknown]>([
		['points', { points: [S, N] }],
		['an end missing', { from: S }],
		['a non-finite end', { from: S, to: [NaN, 58] }]
	])('drops a bad version 1 line and keeps the rest: %s', (_, bad) => {
		const raw = { version: 1, scope: SCOPE, lines: [{ from: S, to: N }, bad], areas: [] };
		expect(fromSaved(raw, counter())!.measurements.map((l) => l.points)).toEqual([[S, N]]);
	});

	it('gives new ids from nextId', () => {
		const lines = [line(1, S, N), line(2, S, M)];
		const saved = toSaved(SCOPE, lines, [makeArea(1, SQUARE)], [NOTE, PLAIN_NOTE]);
		const restored = fromSaved(saved, counter(7))!;
		expect(restored.measurements.map((l) => l.id)).toEqual([7, 8]);
		expect(restored.areas.map((a) => a.id)).toEqual([9]);
		expect(restored.notes.map((n) => n.id)).toEqual([10, 11]);
	});

	it('restores an empty set as empty', () => {
		expect(fromSaved(toSaved(SCOPE, [], [], []), counter())).toEqual({
			measurements: [],
			areas: [],
			notes: []
		});
	});

	it.each([null, undefined, 'x', 1, [], { version: 2, scope: SCOPE, lines: [] }])(
		'gives null for something that is not a stored set: %j',
		(raw) => {
			expect(fromSaved(raw, counter())).toBeNull();
		}
	);

	it('gives null for an unknown version or a missing scope', () => {
		const saved = toSaved(SCOPE, [line(1, S, N)], [], []);
		expect(fromSaved({ ...saved, version: 4 }, counter())).toBeNull();
		expect(fromSaved({ ...saved, version: 0 }, counter())).toBeNull();
		expect(fromSaved({ ...saved, version: '3' }, counter())).toBeNull();
		expect(fromSaved({ ...saved, scope: null }, counter())).toBeNull();
		expect(fromSaved({ ...saved, lines: {} }, counter())).toBeNull();
	});

	it('gives null for a version 3 object without a notes list', () => {
		const saved = toSaved(SCOPE, [line(1, S, N)], [], []);
		expect(fromSaved({ ...saved, notes: undefined }, counter())).toBeNull();
		expect(fromSaved({ ...saved, notes: {} }, counter())).toBeNull();
		expect(fromSaved({ ...saved, notes: null }, counter())).toBeNull();
	});

	const good = toSaved(SCOPE, [line(1, S, N)], [makeArea(1, SQUARE)], []);
	const goodLine = good.lines[0];

	const along = (n: number): LonLat[] =>
		Array.from({ length: n }, (_, i): LonLat => [26 + i / 10_000, 58 + (i % 2) / 10_000]);

	it.each<[string, unknown]>([
		['not an object', 'S–N'],
		['no points', {}],
		['points not a list', { points: S }],
		['1 point', { points: [S] }],
		['a non-finite point', { points: [S, M, [Infinity, 58], N] }],
		['NaN', { points: [[NaN, 58], N] }],
		['a string coordinate', { points: [S, ['26', '58']] }],
		['three numbers', { points: [S, [26, 58, 0]] }],
		['the version 1 shape', { from: S, to: N }],
		['more than MAX_LINE_POINTS', { points: along(MAX_LINE_POINTS + 1) }]
	])('drops a bad line and keeps the rest: %s', (_, bad) => {
		const raw = { ...good, lines: [goodLine, bad, goodLine] };
		const restored = fromSaved(raw, counter())!;
		expect(restored.measurements.map(({ points }) => ({ points }))).toEqual([goodLine, goodLine]);
		expect(restored.areas).toHaveLength(1);
	});

	it('keeps a line of MAX_LINE_POINTS points', () => {
		const raw = { ...good, lines: [{ points: along(MAX_LINE_POINTS) }] };
		const [restored] = fromSaved(raw, counter())!.measurements;
		expect(restored.points).toHaveLength(MAX_LINE_POINTS);
		expect(restored.segments).toHaveLength(MAX_LINE_POINTS - 1);
	});

	const border = toSaved(SCOPE, [], [borderArea(1, [S, M, N])], []).areas[0] as {
		drawn: LonLat[];
		border: Record<string, unknown> & { start: object; ring: number[][] };
	};
	const withBorder = (changes: Record<string, unknown>) => ({
		...border,
		border: { ...border.border, ...changes }
	});

	it.each<[string, unknown]>([
		['not an object', 7],
		['too few corners', { points: SQUARE.slice(0, 2) }],
		['a non-finite corner', { points: [...SQUARE.slice(0, 3), [26.1, -Infinity]] }],
		['sides that cross', { points: [SQUARE[0], SQUARE[2], SQUARE[1], SQUARE[3]] }],
		['a border without drawn points', { ...border, drawn: [S] }],
		['a border without a border', { drawn: border.drawn }],
		['an empty border name', withBorder({ name: '' })],
		['a bad direction', withBorder({ direction: 'sideways' })],
		['an open ring', withBorder({ ring: border.border.ring.slice(0, -1) })],
		['a ring of two corners', withBorder({ ring: border.border.ring.slice(0, 2) })],
		['an edge past the ring', withBorder({ start: { ...border.border.start, edge: 4 } })],
		['a negative edge', withBorder({ start: { ...border.border.start, edge: -1 } })],
		['a fractional edge', withBorder({ start: { ...border.border.start, edge: 0.5 } })],
		['a fraction of 1', withBorder({ end: { ...border.border.start, fraction: 1 } })],
		['a position without a key', withBorder({ start: { edge: 0, fraction: 0.5 } })],
		// The middle point outside the stand: the drawn line crosses the ring.
		['a line crossing the ring', { ...border, drawn: [S, [26.02, 58.005], N] }]
	])('drops a bad area and keeps the rest: %s', (_, bad) => {
		const raw = { ...good, areas: [good.areas[0], bad, border] };
		const restored = fromSaved(raw, counter())!;
		expect(restored.areas.map((area) => area.border?.name ?? 'plain')).toEqual([
			'plain',
			'eraldis 14'
		]);
		expect(restored.measurements).toHaveLength(1);
	});

	it('keeps at most 5 lines and 3 areas, the oldest', () => {
		const lines = Array.from({ length: 7 }, (_, i) => line(i, S, [26.005, 58 + 0.001 * (i + 1)]));
		const areas = Array.from({ length: 5 }, (_, i) =>
			makeArea(
				i,
				SQUARE.map(([lon, lat]): LonLat => [lon + i, lat])
			)
		);
		const restored = fromSaved(toSaved(SCOPE, lines, areas, []), counter())!;
		expect(withoutIds(restored.measurements)).toEqual(withoutIds(lines.slice(0, 5)));
		expect(withoutIds(restored.areas)).toEqual(withoutIds(areas.slice(0, 3)));
	});

	it('caps after dropping bad entries', () => {
		const raw = { ...good, lines: ['bad', ...Array(6).fill(goodLine)] };
		expect(fromSaved(raw, counter())!.measurements).toHaveLength(5);
	});

	const noted = toSaved(SCOPE, [line(1, S, N)], [], [NOTE]);
	const goodNote = noted.notes[0];

	it.each<[string, unknown]>([
		['not an object', 'tormimurd'],
		['no point', { ...goodNote, point: undefined }],
		['a non-finite point', { ...goodNote, point: [Infinity, 58] }],
		['a point of three numbers', { ...goodNote, point: [26, 58, 0] }],
		['a string point', { ...goodNote, point: ['26', '58'] }],
		['no text', { ...goodNote, text: undefined }],
		['a text not a string', { ...goodNote, text: 12 }],
		['an empty text', { ...goodNote, text: '' }],
		['a blank text', { ...goodNote, text: ' \n\t ' }],
		['a text too long', { ...goodNote, text: 'x'.repeat(501) }],
		['no created', { ...goodNote, created: undefined }],
		['a created that is not a date', { ...goodNote, created: 'eile' }],
		['a created that is a number', { ...goodNote, created: 1764000000000 }],
		['no edited', { ...goodNote, edited: undefined }],
		['an edited that is not a date', { ...goodNote, edited: 'homme' }],
		['an edited that is a number', { ...goodNote, edited: 0 }]
	])('drops a bad note and keeps the rest: %s', (_, bad) => {
		const raw = { ...noted, notes: [goodNote, bad, { ...goodNote, text: 'teine' }] };
		const restored = fromSaved(raw, counter())!;
		expect(restored.notes.map(({ text }) => text)).toEqual([NOTE.text, 'teine']);
		expect(restored.measurements).toHaveLength(1);
	});

	it('trims a stored text with spaces at its ends instead of dropping it', () => {
		const raw = { ...noted, notes: [{ ...goodNote, text: `  ${'x'.repeat(500)}\n` }] };
		expect(fromSaved(raw, counter())!.notes.map(({ text }) => text)).toEqual(['x'.repeat(500)]);
	});

	it('keeps at most MAX_NOTES notes, the oldest, after dropping bad ones', () => {
		const notes = Array.from({ length: MAX_NOTES + 1 }, (_, i) => ({ ...goodNote, text: `${i}` }));
		const restored = fromSaved({ ...noted, notes }, counter())!;
		expect(restored.notes).toHaveLength(MAX_NOTES);
		expect(restored.notes.at(-1)!.text).toBe(`${MAX_NOTES - 1}`);
		const withBad = fromSaved({ ...noted, notes: ['bad', ...notes] }, counter())!;
		expect(withBad.notes.map(({ text }) => text)).toEqual(restored.notes.map(({ text }) => text));
	});
});
