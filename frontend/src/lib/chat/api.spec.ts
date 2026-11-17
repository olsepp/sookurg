import { describe, expect, it } from 'vitest';
import { fakeFetch as recordingFetch } from '../testing';
import { ChatRequestError, streamChat, toMapEvent } from './api';
import type { ChatEvent, ChatRequest } from './types';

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
	for await (const event of streamChat(
		{ messages: [{ role: 'user', content: 'Tere' }] },
		undefined,
		fetchFn
	)) {
		events.push(event);
	}
	return events;
}

describe('streamChat', () => {
	it('yields status, map, text, error and done events and skips unknown ones', async () => {
		const parcel = {
			layer: 'parcel',
			scope: 'ky:21401:001:0123',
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
			{ type: 'map', ...parcel, outline: null },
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
		const scope = `ky:${id}`; // events without a scope (stored before spec 07)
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
			{
				type: 'map',
				layer: 'stand',
				scope,
				cadastral_id: id,
				geojson,
				highlight: 'SJ286-14',
				outline: null
			},
			{
				type: 'map',
				layer: 'stands',
				scope,
				cadastral_id: id,
				geojson,
				highlight: null,
				outline: null
			}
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

describe('streamChat request and conversation events', () => {
	function sse(...events: string[]): Response {
		return new Response(events.join(''), { headers: { 'Content-Type': 'text/event-stream' } });
	}

	it('sends either body shape as is', async () => {
		const { requests, fetchFn } = recordingFetch(sse(), sse());
		const drain = async (request: ChatRequest) => {
			for await (const event of streamChat(request, undefined, fetchFn)) void event;
		};
		await drain({ messages: [{ role: 'user', content: 'Tere' }] });
		await drain({ conversation_id: null, message: 'Tere' });

		expect(requests.map((r) => [r.method, r.url, r.body])).toEqual([
			['POST', '/api/chat', { messages: [{ role: 'user', content: 'Tere' }] }],
			['POST', '/api/chat', { conversation_id: null, message: 'Tere' }]
		]);
	});

	it('parses conversation events and skips malformed ones', async () => {
		const conversation = (data: object) => `event: conversation\ndata: ${JSON.stringify(data)}\n\n`;
		const events = await collect(
			fakeFetch([
				conversation({ id: '3f0c', title: 'Mis on boniteet?' }),
				conversation({ id: 42, title: 'x' }),
				conversation({ id: '3f0c' }),
				conversation({ id: '', title: 'x' }),
				'event: done\ndata: {}\n\n'
			])
		);
		expect(events).toEqual([
			{ type: 'conversation', id: '3f0c', title: 'Mis on boniteet?' },
			{ type: 'done' }
		]);
	});

	it('keeps the status of a refused request', async () => {
		const response = new Response(JSON.stringify({ detail: 'x' }), { status: 409 });
		const { fetchFn } = recordingFetch(response);
		const run = async () => {
			for await (const event of streamChat(
				{ conversation_id: 'c', message: 'Tere' },
				undefined,
				fetchFn
			))
				void event;
		};
		await expect(run()).rejects.toMatchObject({
			message: 'Server vastas veaga (409). Proovi uuesti.',
			status: 409
		});
	});
});

describe('toMapEvent', () => {
	it('checks restored events like streamed ones', () => {
		const geojson = { type: 'FeatureCollection', features: [] };
		expect(toMapEvent({ layer: 'parcel', cadastral_id: 'x', geojson, highlight: null })).toEqual({
			type: 'map',
			layer: 'parcel',
			scope: 'ky:x', // stored before spec 07: no scope
			cadastral_id: 'x',
			geojson,
			highlight: null,
			outline: null
		});
		expect(toMapEvent(null)).toBeNull();
		expect(toMapEvent('parcel')).toBeNull();
		expect(toMapEvent({ layer: 'stand', cadastral_id: 'x', geojson, highlight: null })).toBeNull();
		// Neither a scope nor a unit to make one from.
		expect(toMapEvent({ layer: 'parcel', cadastral_id: null, geojson })).toBeNull();
	});

	it('takes property and search events, which have no unit', () => {
		const geojson = { type: 'FeatureCollection', features: [] };
		for (const [layer, scope] of [
			['parcel', 'kinnistu:149838'],
			['property', 'kinnistu:149838'],
			['stands', 'kinnistu:149838'],
			['matches', 'otsing:Kõnnu|Tõrva']
		]) {
			expect(toMapEvent({ layer, scope, cadastral_id: null, geojson, highlight: null })).toEqual({
				type: 'map',
				layer,
				scope,
				cadastral_id: null,
				geojson,
				highlight: null,
				outline: null
			});
		}
	});

	it("keeps a stand highlight's unit outline, and only that", () => {
		const geojson = { type: 'FeatureCollection', features: [] };
		const outline = { type: 'FeatureCollection', features: [] };
		const stand = { layer: 'stand', scope: 'ky:x', cadastral_id: 'x', geojson, highlight: '1' };
		expect(toMapEvent({ ...stand, outline })?.outline).toBe(outline);
		expect(toMapEvent({ ...stand, outline: { type: 'Feature' } })?.outline).toBeNull();
		const parcel = { ...stand, layer: 'parcel', highlight: null, outline };
		expect(toMapEvent(parcel)?.outline).toBeNull();
	});
});
