import { ApiError, genericStatusMessage, send } from '../http';
import { SseParser } from './sse';
import type {
	ChatEvent,
	ChatRequest,
	FeatureCollection,
	MapEvent,
	MapLayer,
	SseEvent
} from './types';

/**
 * An error whose message is safe to show to the user (Estonian). The same class as the
 * other API errors, so `status` tells a 404 or 401 apart.
 */
export const ChatRequestError = ApiError;
export type ChatRequestError = ApiError;

/**
 * Send a chat request (anonymous `{messages}` or saved `{conversation_id, message}`) to the
 * backend and yield its events as they stream in.
 *
 * `EventSource` only supports GET, so this uses `fetch` and reads the body stream.
 * Unknown event types and malformed events are skipped, so the backend can add new ones safely.
 * Aborting `signal` stops the request; the caller handles the resulting AbortError.
 */
export async function* streamChat(
	request: ChatRequest,
	signal?: AbortSignal,
	fetchFn: typeof fetch = fetch
): AsyncGenerator<ChatEvent> {
	const response = await send(fetchFn, '/api/chat', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
		body: JSON.stringify(request),
		signal
	});

	// Kept generic on purpose (spec 06 §7.1); `status` is there for callers that care.
	if (!response.ok || !response.body) {
		throw new ApiError(genericStatusMessage(response.status), response.status);
	}

	const parser = new SseParser();
	const decoder = new TextDecoder();
	const reader = response.body.getReader();
	try {
		while (true) {
			const { done, value } = await reader.read();
			const text = done ? decoder.decode() : decoder.decode(value, { stream: true });
			for (const raw of parser.push(text)) {
				const event = toChatEvent(raw);
				if (event) yield event;
				if (event?.type === 'done') return;
			}
			if (done) return;
		}
	} finally {
		reader.releaseLock();
	}
}

function toChatEvent(raw: SseEvent): ChatEvent | null {
	let data: Record<string, unknown>;
	try {
		data = JSON.parse(raw.data);
	} catch {
		return null;
	}
	if (typeof data !== 'object' || data === null) return null;
	switch (raw.event) {
		case 'conversation':
			if (typeof data.id !== 'string' || !data.id || typeof data.title !== 'string') return null;
			return { type: 'conversation', id: data.id, title: data.title };
		case 'text':
			return typeof data.delta === 'string' ? { type: 'text', delta: data.delta } : null;
		case 'status':
			return typeof data.message === 'string' ? { type: 'status', message: data.message } : null;
		case 'map':
			return toMapEvent(data);
		case 'source':
			if (typeof data.source !== 'string' || !data.source) return null;
			return {
				type: 'source',
				source: data.source,
				detail: typeof data.detail === 'string' && data.detail ? data.detail : null
			};
		case 'error':
			return typeof data.message === 'string' ? { type: 'error', message: data.message } : null;
		case 'done':
			return { type: 'done' };
		default:
			return null;
	}
}

const MAP_LAYERS: readonly string[] = [
	'parcel',
	'property',
	'stands',
	'stand',
	'matches'
] satisfies MapLayer[];

/**
 * A `map` event's data (from the SSE stream, or restored from a saved conversation), or
 * null if it is malformed or has a layer this client doesn't know. Events stored before
 * spec 07 have no `scope`: they were all about one unit, so it is `ky:<cadastral_id>`.
 */
export function toMapEvent(data: unknown): MapEvent | null {
	if (typeof data !== 'object' || data === null) return null;
	const fields = data as Record<string, unknown>;
	const { layer, scope, cadastral_id, geojson, highlight, outline } = fields;
	if (typeof layer !== 'string' || !MAP_LAYERS.includes(layer)) return null;
	const unit = typeof cadastral_id === 'string' && cadastral_id ? cadastral_id : null;
	const eventScope = typeof scope === 'string' && scope ? scope : unit && `ky:${unit}`;
	if (!eventScope) return null;
	if (!isFeatureCollection(geojson)) return null;
	// A stand to highlight needs its name.
	if (layer === 'stand' && typeof highlight !== 'string') return null;
	return {
		type: 'map',
		layer: layer as MapLayer,
		scope: eventScope,
		cadastral_id: unit,
		geojson,
		highlight: typeof highlight === 'string' ? highlight : null,
		outline: layer === 'stand' && isFeatureCollection(outline) ? outline : null
	};
}

export function isFeatureCollection(value: unknown): value is FeatureCollection {
	if (typeof value !== 'object' || value === null) return false;
	const { type, features } = value as Record<string, unknown>;
	return type === 'FeatureCollection' && Array.isArray(features);
}
