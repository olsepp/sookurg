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
	it('yields status, map, text, error and done events and skips unknown ones', async () => {
		const parcel = {
			layer: 'parcel',
			cadastral_id: '21401:001:0123',
			geojson: {
				type: 'FeatureCollection',
				features: [
					{
						type: 'Feature',
						geometry: { type: 'Polygon', coordinates: [[[24.49, 58.2]]] },
						properties: { cadastral_id: '21401:001:0123' }
					}
				]
			},
			highlight: null
		};
		const events = await collect(
			fakeFetch([
				'event: status\ndata: {"message": "Otsin katastriüksust 21401:001:0123…"}\n\n',
				`event: map\ndata: ${JSON.stringify(parcel)}\n\n`,
				'event: text\ndata: {"delta": "Kasvu"}\n\nevent: text\ndata: {"delta": "koht"}\n',
				'\nevent: map\ndata: {"geojson": {}}\n\n', // malformed: skipped
				'event: future\ndata: {"x": 1}\n\n', // unknown type: skipped
				'event: error\ndata: {"message": "Viga"}\n\nevent: done\ndata: {}\n\n'
			])
		);
		expect(events).toEqual([
			{ type: 'status', message: 'Otsin katastriüksust 21401:001:0123…' },
			{ type: 'map', ...parcel },
			{ type: 'text', delta: 'Kasvu' },
			{ type: 'text', delta: 'koht' },
			{ type: 'error', message: 'Viga' },
			{ type: 'done' }
		]);
	});

	it('parses a stand highlight and skips malformed or unknown map events', async () => {
		const geojson = { type: 'FeatureCollection', features: [] };
		const map = (data: object) => `event: map\ndata: ${JSON.stringify(data)}\n\n`;
		const id = '21401:001:0123';
		const events = await collect(
			fakeFetch([
				map({ layer: 'stand', cadastral_id: id, geojson, highlight: 'SJ286-14' }),
				map({ layer: 'stands', cadastral_id: id, geojson }), // highlight left out: null
				map({ layer: 'notifications', cadastral_id: id, geojson, highlight: null }),
				map({ layer: 'stand', cadastral_id: id, geojson, highlight: null }),
				map({ layer: 'parcel', geojson, highlight: null }),
				map({ layer: 'parcel', cadastral_id: id, geojson: { type: 'Feature' } }),
				map({ layer: 'parcel', cadastral_id: id, geojson: { type: 'FeatureCollection' } }),
				'event: map\ndata: not json\n\n',
				'event: map\ndata: null\n\n'
			])
		);
		expect(events).toEqual([
			{ type: 'map', layer: 'stand', cadastral_id: id, geojson, highlight: 'SJ286-14' },
			{ type: 'map', layer: 'stands', cadastral_id: id, geojson, highlight: null }
		]);
	});

	it('parses source events and skips malformed ones', async () => {
		const source = (data: object) => `event: source\ndata: ${JSON.stringify(data)}\n\n`;
		const events = await collect(
			fakeFetch([
				source({ source: 'Keskkonnaagentuur, metsaregister', detail: 'inventeeritud 2012–2022' }),
				source({ source: 'Maa- ja Ruumiamet, katastriregister', detail: null }),
				source({ source: 'Maa- ja Ruumiamet, katastriregister' }), // detail left out: null
				source({ detail: 'inventeeritud 2012' }), // no source: skipped
				source({ source: '', detail: 'x' }) // empty source: skipped
			])
		);
		expect(events).toEqual([
			{
				type: 'source',
				source: 'Keskkonnaagentuur, metsaregister',
				detail: 'inventeeritud 2012–2022'
			},
			{ type: 'source', source: 'Maa- ja Ruumiamet, katastriregister', detail: null },
			{ type: 'source', source: 'Maa- ja Ruumiamet, katastriregister', detail: null }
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
