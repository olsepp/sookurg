/**
 * The history an anonymous chat sends with each question: the same rules as the backend's
 * `history/rules.py:build_history` for a saved chat (keep them in step).
 */
import type { ChatMessage, MapEvent, MessageRole } from './types';

/** Must match the backend's CHAT_MAX_MESSAGES. Odd, so the trimmed history starts with 'user'. */
export const MAX_HISTORY_MESSAGES = 39;
/** Must match the backend's CHAT_MAX_MESSAGE_CHARS. */
export const MAX_INPUT_CHARS = 4000;

/** At most this many cadastral numbers in a map note's context line (as the backend). */
export const CONTEXT_MAX_UNITS = 10;

/** What the history needs of a chat entry. */
export interface HistoryEntry {
	role: MessageRole;
	content: string;
	/** A map note's events (live notes only; a saved chat's history is built by the server). */
	mapEvents?: readonly MapEvent[];
}

/**
 * The messages to send with `message`: each user message followed by a non-empty answer (a
 * failed or stopped one is skipped; map notes between don't break a pair), then `message`;
 * the newest `MAX_HISTORY_MESSAGES`. The newest map note after the last pair becomes a
 * context line in front of `message` (`mapNoteContext`), only when the two together stay
 * within `MAX_INPUT_CHARS`: the backend checks every user message of an anonymous history
 * against that limit, and a long question matters more than the line.
 */
export function toHistory(messages: readonly HistoryEntry[], message: string): ChatMessage[] {
	const history: ChatMessage[] = [];
	let after = 0;
	for (let i = 0; i + 1 < messages.length; i++) {
		const [question, answer] = [messages[i], messages[i + 1]];
		if (question.role !== 'user' || answer.role !== 'assistant') continue;
		if (!answer.content.trim()) continue;
		history.push({ role: 'user', content: question.content });
		history.push({ role: 'assistant', content: answer.content });
		after = i + 2;
	}
	const note = messages.slice(after).findLast((m) => m.role === 'map');
	const context = note?.mapEvents ? mapNoteContext(note.mapEvents) : null;
	const withContext = context ? `${context}\n${message}` : message;
	const content = withContext.length <= MAX_INPUT_CHARS ? withContext : message;
	return [...history, { role: 'user' as const, content }].slice(-MAX_HISTORY_MESSAGES);
}

/**
 * The one line the model gets about a map note: what the user opened, from its `parcel`
 * event's scope and unit outlines, never coordinates. "(Kasutaja avas kaardil kinnistu
 * 5765750, katastriüksus 21401:001:0123.)" or "(Kasutaja avas kaardil katastriüksuse
 * 21401:001:0123.)". Null when the events show neither. As the backend's `map_note_context`.
 */
export function mapNoteContext(events: readonly MapEvent[]): string | null {
	const parcel = events.find((e) => e.layer === 'parcel');
	if (!parcel) return null;
	const scope = parcel.scope || `ky:${parcel.cadastral_id}`;
	if (scope.startsWith('ky:')) {
		return `(Kasutaja avas kaardil katastriüksuse ${scope.slice('ky:'.length)}.)`;
	}
	if (!scope.startsWith('kinnistu:')) return null;
	const units = [
		...new Set(
			parcel.geojson.features
				.map((f) => f.properties?.cadastral_id)
				.filter((id): id is string => typeof id === 'string')
		)
	].sort(byCodePoint);
	let text = `(Kasutaja avas kaardil kinnistu ${scope.slice('kinnistu:'.length)}`;
	if (units.length === 1) text += `, katastriüksus ${units[0]}`;
	else if (units.length > 1) {
		const more = units.length - CONTEXT_MAX_UNITS;
		text += `, katastriüksused ${units.slice(0, CONTEXT_MAX_UNITS).join(', ')}`;
		if (more > 0) text += ` ja veel ${more}`;
	}
	return `${text}.)`;
}

/** Python's string order (cadastral numbers are ASCII, so code units do). */
function byCodePoint(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}
