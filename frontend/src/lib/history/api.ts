import { requestJson } from '../http';
import type { MessageSource } from '../chat/types';
import type { SavedMeasurements } from '../map/saved';

/** A saved conversation in the list. Timestamps are ISO 8601 with a timezone. */
export interface ConversationSummary {
	id: string;
	title: string;
	created_at: string;
	updated_at: string;
}

/** A stored message, as `GET /api/conversations/{id}` returns it. */
export interface StoredMessage {
	role: 'user' | 'assistant';
	content: string;
	error: string | null;
	stopped: boolean;
	sources: MessageSource[];
	/** The scope of the answer's `stands` map event, e.g. `ky:21401:001:0123`. */
	stands_scope: string | null;
}

export interface Conversation extends ConversationSummary {
	messages: StoredMessage[];
	/**
	 * The map state at the end of the conversation (at most one event per layer, in order),
	 * as the `map` SSE events sent it. Unchecked: validate each one before use.
	 */
	map_events: unknown[];
	/**
	 * The lines and areas measured in the chat (spec 11 §4.1), or null when there are none or
	 * they belong to another scope than the map's at the end. Unchecked: parse before use.
	 */
	measurements: unknown;
}

export interface HistoryApi {
	listConversations(q?: string, signal?: AbortSignal): Promise<ConversationSummary[]>;
	getConversation(id: string, signal?: AbortSignal): Promise<Conversation>;
	renameConversation(id: string, title: string): Promise<ConversationSummary>;
	deleteConversation(id: string): Promise<void>;
	deleteAllConversations(): Promise<void>;
	/** Drop a failed last question and answer, before "Proovi uuesti" sends it again. */
	deleteLastTurn(id: string): Promise<void>;
	/** Store the chat's measurements in place of the earlier ones (empty: none). */
	saveMeasurements(id: string, measurements: SavedMeasurements): Promise<void>;
}

/** The `/api/conversations` endpoints. Errors are `ApiError`s with the backend's `detail`. */
export function createHistoryApi(fetchFn: typeof fetch = fetch): HistoryApi {
	const url = (id: string) => `/api/conversations/${encodeURIComponent(id)}`;
	return {
		listConversations(q, signal) {
			const query = q?.trim();
			const search = query ? `?${new URLSearchParams({ q: query })}` : '';
			return requestJson(fetchFn, `/api/conversations${search}`, { signal });
		},
		getConversation(id, signal) {
			return requestJson(fetchFn, url(id), { signal });
		},
		renameConversation(id, title) {
			return requestJson(fetchFn, url(id), { method: 'PATCH', body: { title } });
		},
		deleteConversation(id) {
			return requestJson(fetchFn, url(id), { method: 'DELETE' });
		},
		deleteAllConversations() {
			return requestJson(fetchFn, '/api/conversations', { method: 'DELETE' });
		},
		deleteLastTurn(id) {
			return requestJson(fetchFn, `${url(id)}/last-turn`, { method: 'DELETE' });
		},
		saveMeasurements(id, measurements) {
			return requestJson(fetchFn, `${url(id)}/measurements`, {
				method: 'PUT',
				body: measurements
			});
		}
	};
}
