/**
 * The finished lines, areas and notes of a saved chat, as stored with the conversation (spec
 * 11 §4.1, spec 12 §7.1, spec 14 §7.1), and how they are rebuilt from it. Only the geometry
 * is stored, and a note's text and dates: lengths, areas and a border area's full outline are
 * measured again on restore, so a stored value can't disagree with the geometry.
 */
import type { MapScope } from '../chat/types';
import {
	closeAlong,
	makeArea,
	makeBorderArea,
	makeLine,
	MAX_AREAS,
	MAX_LINE_POINTS,
	MAX_MEASUREMENTS,
	selfCrosses,
	type AreaBorder,
	type AreaMeasurement,
	type BorderDirection,
	type BorderPosition,
	type LonLat,
	type Measurement
} from './measure';
import { MAX_NOTES, noteText, type MapNote } from './notes';

/**
 * The stored shape's version, written by `toSaved`. `fromSaved` also reads version 1 (lines
 * as `{ from, to }`, from chats saved before spec 12) and version 2 (no notes, before spec
 * 14); anything else restores nothing.
 */
export const SAVED_VERSION = 3;

/** A finished line: its points, `[lon, lat]`, 2 to `MAX_LINE_POINTS`. */
export interface SavedLine {
	points: LonLat[];
}

/** An ordinary area: its corners, `[lon, lat]`. */
export interface SavedPlainArea {
	points: LonLat[];
}

/**
 * A border area: its drawn points only (`[lon, lat]`), and how it is closed along its
 * outline (the ring on the view, EPSG:3857, as in memory).
 */
export interface SavedBorderArea {
	drawn: LonLat[];
	border: Omit<AreaBorder, 'drawn' | 'ring'> & { ring: number[][] };
}

export type SavedArea = SavedPlainArea | SavedBorderArea;

/** A note without its id. The server may give its dates in another ISO form (`+00:00`). */
export type SavedNote = Omit<MapNote, 'id'>;

/** What is stored for one conversation: the measurements and notes of one scope, oldest first. */
export interface SavedMeasurements {
	version: typeof SAVED_VERSION;
	/** The map scope they were measured in; they are restored only in that scope. */
	scope: MapScope;
	lines: SavedLine[];
	areas: SavedArea[];
	notes: SavedNote[];
}

/** The stored shape of the finished `measurements`, the `areas` and the `notes` of `scope`. */
export function toSaved(
	scope: MapScope,
	measurements: readonly Measurement[],
	areas: readonly AreaMeasurement[],
	notes: readonly MapNote[]
): SavedMeasurements {
	return {
		version: SAVED_VERSION,
		scope,
		lines: measurements.map(({ points }) => ({ points: points.map(pair) })),
		areas: areas.map((area): SavedArea => {
			const { border } = area;
			if (!border) return { points: area.points.map(pair) };
			const { name, ring, direction, start, end } = border;
			return {
				drawn: area.points.slice(0, border.drawn).map(pair),
				border: {
					name,
					ring: ring.map((corner) => [...corner]),
					direction,
					start: { ...start },
					end: { ...end }
				}
			};
		}),
		notes: notes.map(({ point, text, created, edited }) => ({
			point: pair(point),
			text,
			created,
			edited
		}))
	};
}

/**
 * The lines, areas and notes of a stored object, the lines and areas measured again, with new
 * ids from `nextId`. Null for anything but an object of version 1, 2 or 3 with a scope and its
 * lists (version 3: `notes` too; 1 and 2 restore no notes). A single bad entry is dropped and
 * the rest kept: a malformed one, a line of fewer than 2 or more than `MAX_LINE_POINTS` points
 * (version 2 and up), an ordinary area whose sides cross, a border area whose side, closed
 * along its ring again, isn't valid, or a note whose text is blank or too long or whose dates
 * aren't dates. At most `MAX_MEASUREMENTS` lines, `MAX_AREAS` areas and `MAX_NOTES` notes are
 * kept, the oldest.
 */
export function fromSaved(
	raw: unknown,
	nextId: () => number
): { measurements: Measurement[]; areas: AreaMeasurement[]; notes: MapNote[] } | null {
	if (!isRecord(raw) || typeof raw.scope !== 'string') return null;
	const { version } = raw;
	if (version !== 1 && version !== 2 && version !== SAVED_VERSION) return null;
	if (!Array.isArray(raw.lines) || !Array.isArray(raw.areas)) return null;
	const rawNotes = version === SAVED_VERSION ? raw.notes : [];
	if (!Array.isArray(rawNotes)) return null;

	const measurements: Measurement[] = [];
	for (const entry of raw.lines) {
		if (measurements.length === MAX_MEASUREMENTS) break;
		const points = version === 1 ? linePointsV1(entry) : linePoints(entry);
		if (points !== null) measurements.push(makeLine(nextId(), points));
	}

	const areas: AreaMeasurement[] = [];
	for (const entry of raw.areas) {
		if (areas.length === MAX_AREAS) break;
		const area = restoreArea(entry, nextId);
		if (area !== null) areas.push(area);
	}

	const notes: MapNote[] = [];
	for (const entry of rawNotes) {
		if (notes.length === MAX_NOTES) break;
		const note = restoreNote(entry);
		if (note !== null) notes.push({ id: nextId(), ...note });
	}
	return { measurements, areas, notes };
}

/** A version 3 note, its text trimmed and its dates in UTC (`toISOString`). */
function restoreNote(entry: unknown): SavedNote | null {
	if (!isRecord(entry)) return null;
	const { point, text, created, edited } = entry;
	if (!isLonLat(point) || typeof text !== 'string') return null;
	const trimmed = noteText(text);
	const createdAt = isoDate(created);
	if (trimmed === null || createdAt === null) return null;
	if (edited === null) return { point: pair(point), text: trimmed, created: createdAt, edited };
	const editedAt = isoDate(edited);
	if (editedAt === null) return null;
	return { point: pair(point), text: trimmed, created: createdAt, edited: editedAt };
}

/** `value` as a UTC ISO string, if it is a string `Date.parse` reads; else null. */
function isoDate(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	const time = Date.parse(value);
	return Number.isNaN(time) ? null : new Date(time).toISOString();
}

/** A version 1 line's points: `{ from, to }`. */
function linePointsV1(entry: unknown): LonLat[] | null {
	if (!isRecord(entry)) return null;
	const { from, to } = entry;
	return isLonLat(from) && isLonLat(to) ? [pair(from), pair(to)] : null;
}

/** A version 2 line's points: `{ points }`, 2 to `MAX_LINE_POINTS` of them. */
function linePoints(entry: unknown): LonLat[] | null {
	if (!isRecord(entry)) return null;
	const { points } = entry;
	if (!isLonLats(points, 2) || points.length > MAX_LINE_POINTS) return null;
	return points.map(pair);
}

function restoreArea(entry: unknown, nextId: () => number): AreaMeasurement | null {
	if (!isRecord(entry)) return null;
	if ('points' in entry) {
		const { points } = entry;
		if (!isLonLats(points, 3) || selfCrosses(points, true)) return null;
		return makeArea(nextId(), points);
	}
	const { drawn } = entry;
	const border = parseBorder(entry.border);
	if (!isLonLats(drawn, 2) || border === null) return null;
	const sides = closeAlong(drawn, border.ring, border.start, border.end);
	if (!sides.some((side) => side.direction === border.direction && side.valid)) return null;
	return makeBorderArea(nextId(), drawn, border);
}

/** A stored border without `drawn`, or null if any part of it is malformed. */
function parseBorder(raw: unknown): Omit<AreaBorder, 'drawn'> | null {
	if (!isRecord(raw)) return null;
	const { name, ring, direction, start, end } = raw;
	if (typeof name !== 'string' || name === '') return null;
	if (!isRing(ring) || !isDirection(direction)) return null;
	const edges = ring.length - 1;
	if (!isPosition(start, edges) || !isPosition(end, edges)) return null;
	return { name, ring: ring.map(pair), direction, start: position(start), end: position(end) };
}

function position({ key, edge, fraction }: BorderPosition): BorderPosition {
	return { key, edge, fraction };
}

function pair([lon, lat]: LonLat): LonLat {
	return [lon, lat];
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isLonLat(value: unknown): value is LonLat {
	return (
		Array.isArray(value) &&
		value.length === 2 &&
		value.every((n) => typeof n === 'number' && Number.isFinite(n))
	);
}

function isLonLats(value: unknown, min: number): value is LonLat[] {
	return Array.isArray(value) && value.length >= min && value.every(isLonLat);
}

/**
 * A closed ring of at least 3 corners on the view: the last repeats the first. Its corners
 * are `[x, y]` pairs, the same shape as `LonLat`.
 */
function isRing(value: unknown): value is LonLat[] {
	if (!isLonLats(value, 4)) return false; // same shape: pairs of finite numbers
	const first = value[0];
	const last = value[value.length - 1];
	return first[0] === last[0] && first[1] === last[1];
}

function isDirection(value: unknown): value is BorderDirection {
	return value === 'forward' || value === 'backward';
}

/** A position on a ring with `edges` edges: a whole edge number below it, `fraction` in [0, 1). */
function isPosition(value: unknown, edges: number): value is BorderPosition {
	if (!isRecord(value)) return false;
	const { key, edge, fraction } = value;
	return (
		typeof key === 'string' &&
		typeof edge === 'number' &&
		Number.isInteger(edge) &&
		edge >= 0 &&
		edge < edges &&
		typeof fraction === 'number' &&
		fraction >= 0 &&
		fraction < 1
	);
}
