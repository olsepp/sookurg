import { SseParser } from './sse';
import type {
	ChatEvent,
	ChatMessage,
	FeatureCollection,
	MapEvent,
	MapLayer,
	SseEvent
} from './types';

/** An error whose message is safe to show to the user (Estonian). */
export class ChatRequestError extends Error {}

/**
 * Send the conversation to the backend and yield its events as they stream in.
 *
 * `EventSource` only supports GET, so this uses `fetch` and reads the body stream.
 * Unknown event types and malformed events are skipped, so the backend can add new ones safely.
 * Aborting `signal` stops the request; the caller handles the resulting AbortError.
 */
export async function* streamChat(
	messages: ChatMessage[],
	signal?: AbortSignal,
	fetchFn: typeof fetch = fetch
): AsyncGenerator<ChatEvent> {
	let response: Response;
	try {
		response = await fetchFn('/api/chat', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
			body: JSON.stringify({ messages }),
			signal
		});
	} catch (error) {
		if (signal?.aborted) throw error;
		throw new ChatRequestError('Serveriga ei saanud ühendust. Kas taustateenus töötab?');
	}

	if (!response.ok || !response.body) {
		throw new ChatRequestError(`Server vastas veaga (${response.status}). Proovi uuesti.`);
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

const MAP_LAYERS: readonly string[] = ['parcel', 'stands', 'stand'] satisfies MapLayer[];

/** A `map` event, or null if it is malformed or has a layer this client doesn't know. */
function toMapEvent(data: Record<string, unknown>): MapEvent | null {
	const { layer, cadastral_id, geojson, highlight } = data;
	if (typeof layer !== 'string' || !MAP_LAYERS.includes(layer)) return null;
	if (typeof cadastral_id !== 'string' || !cadastral_id) return null;
	if (!isFeatureCollection(geojson)) return null;
	// A stand to highlight needs its name.
	if (layer === 'stand' && typeof highlight !== 'string') return null;
	return {
		type: 'map',
		layer: layer as MapLayer,
		cadastral_id,
		geojson,
		highlight: typeof highlight === 'string' ? highlight : null
	};
}

export function isFeatureCollection(value: unknown): value is FeatureCollection {
	if (typeof value !== 'object' || value === null) return false;
	const { type, features } = value as Record<string, unknown>;
	return type === 'FeatureCollection' && Array.isArray(features);
}
