/**
 * Notes on the map (spec 14 §4): a point with a short text and its dates. A note stores no
 * stand or cadastral unit, only where it is.
 */
import type { LonLat } from './measure';

/** How many notes the map holds at once. Mirrored by the backend's `MAX_NOTES`. */
export const MAX_NOTES = 50;

/**
 * How long a note's text can be. Mirrored by the backend's `MAX_NOTE_CHARS`; the text box's
 * `maxlength` counts UTF-16 units, which are never fewer than the backend's code points.
 */
export const MAX_NOTE_CHARS = 500;

export interface MapNote {
	/** Unique while the map state lives, for keys; not shown or stored. */
	id: number;
	/** Where it is, `[lon, lat]`. */
	point: LonLat;
	/** 1 to `MAX_NOTE_CHARS` characters, not only whitespace; may hold line breaks. */
	text: string;
	/** When it was written and when its text last changed: ISO 8601, UTC. */
	created: string;
	edited: string | null;
}

/** `raw` with its ends trimmed, or null when that is blank or longer than `MAX_NOTE_CHARS`. */
export function noteText(raw: string): string | null {
	const text = raw.trim();
	return text === '' || text.length > MAX_NOTE_CHARS ? null : text;
}

const DATE = new Intl.DateTimeFormat('et-EE', {
	day: '2-digit',
	month: '2-digit',
	year: 'numeric'
});

/**
 * When `note` was written, in the browser's time zone: "24.11.2026", or
 * "24.11.2026 · muudetud 25.11.2026" once its text has changed.
 */
export function noteDate({ created, edited }: Pick<MapNote, 'created' | 'edited'>): string {
	const written = DATE.format(new Date(created));
	return edited === null ? written : `${written} · muudetud ${DATE.format(new Date(edited))}`;
}
