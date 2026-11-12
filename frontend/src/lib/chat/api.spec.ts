import { describe, expect, it } from 'vitest';
import { ChatRequestError, streamChat } from './api';
import type { ChatEvent } from './types';

/** A fetch stub that streams the given chunks as the response body. */
function fakeFetch(chunks: string[], status = 200): typeof fetch {
	return async () => {
		const encoder = new TextEncoder();
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
				controller.close();
			}
		});
		return new Response(body, { status, headers: { 'Content-Type': 'text/event-stream' } });
	};
}

async function collect(fetchFn: typeof fetch): Promise<ChatEvent[]> {
	const events: ChatEvent[] = [];
	for await (const event of streamChat([{ role: 'user', content: 'Tere' }], undefined, fetchFn)) {
		events.push(event);
	}
	return events;
}

describe('streamChat', () => {
	it('yields status, text, error and done events and skips unknown ones', async () => {
		const events = await collect(
			fakeFetch([
				'event: status\ndata: {"message": "Otsin katastriüksust 21401:001:0123…"}\n\n',
				'event: text\ndata: {"delta": "Kasvu"}\n\nevent: text\ndata: {"delta": "koht"}\n',
				'\nevent: map\ndata: {"geojson": {}}\n\n',
				'event: error\ndata: {"message": "Viga"}\n\nevent: done\ndata: {}\n\n'
			])
		);
		expect(events).toEqual([
			{ type: 'status', message: 'Otsin katastriüksust 21401:001:0123…' },
			{ type: 'text', delta: 'Kasvu' },
			{ type: 'text', delta: 'koht' },
			{ type: 'error', message: 'Viga' },
			{ type: 'done' }
		]);
	});

	it('decodes multi-byte characters split across chunks', async () => {
		const bytes = new TextEncoder().encode('event: text\ndata: {"delta": "õüäö"}\n\n');
		const fetchFn: typeof fetch = async () =>
			new Response(
				new ReadableStream<Uint8Array>({
					start(controller) {
						// Split in the middle of a multi-byte character.
						controller.enqueue(bytes.slice(0, 22));
						controller.enqueue(bytes.slice(22));
						controller.close();
					}
				})
			);
		expect(await collect(fetchFn)).toEqual([{ type: 'text', delta: 'õüäö' }]);
	});

	it('throws a user-facing error on a non-2xx response', async () => {
		await expect(collect(fakeFetch([], 422))).rejects.toBeInstanceOf(ChatRequestError);
	});

	it('throws a user-facing error when the server is unreachable', async () => {
		const failing: typeof fetch = async () => {
			throw new TypeError('Failed to fetch');
		};
		await expect(collect(failing)).rejects.toThrow('Serveriga ei saanud ühendust');
	});
});
