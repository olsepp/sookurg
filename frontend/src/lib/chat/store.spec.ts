import { describe, expect, it } from 'vitest';
import type { Conversation, SavedMapOpening, StoredMessage } from '../history/api';
import { ApiError, MSG_UNREACHABLE } from '../http';
import { makeLine, type LonLat } from '../map/measure';
import { MSG_TRACK_LOCKED } from '../map/state.svelte';
import { toSaved, type SavedMeasurements } from '../map/saved';
import { ChatRequestError, toMapEvent } from './api';
import {
	addSource,
	ChatStore,
	formatSources,
	MSG_BUSY,
	MSG_MEASUREMENTS_NOT_SAVED,
	type ConversationUpdate,
	type FetchOpenMap,
	type StreamChat
} from './store.svelte';
import type { ChatEvent, ChatRequest, MapOpening, OpenKind } from './types';

const CADASTRE = 'Maa- ja Ruumiamet, katastriregister';
const FOREST = 'Keskkonnaagentuur, metsaregister';

/**
 * A fake `streamChat` that answers each request with the next script (an Error in it is
 * thrown, like a failed request); records the history it was sent.
 */
function fakeStreamChat(...scripts: (ChatEvent | Error)[][]) {
	const requests: ChatRequest[] = [];
	const streamChat: StreamChat = async function* (request) {
		requests.push(request);
		for (const item of scripts.shift() ?? []) {
			if (item instanceof Error) throw item;
			yield item;
		}
	};
	return { requests, streamChat };
}

describe('addSource', () => {
	it('groups by register and keeps each detail once, in arrival order', () => {
		let sources = addSource([], CADASTRE, 'muudetud 17.10.2026');
		sources = addSource(sources, FOREST, 'inventeeritud 2012–2022');
		sources = addSource(sources, FOREST, 'inventeeritud 01.01.2012');
		sources = addSource(sources, FOREST, 'inventeeritud 2012–2022'); // again: kept once
		sources = addSource(sources, CADASTRE, null); // nothing new
		expect(sources).toEqual([
			{ source: CADASTRE, details: ['muudetud 17.10.2026'] },
			{ source: FOREST, details: ['inventeeritud 2012–2022', 'inventeeritud 01.01.2012'] }
		]);
	});

	it('keeps a source without a detail', () => {
		expect(addSource([], FOREST, null)).toEqual([{ source: FOREST, details: [] }]);
	});
});

describe('formatSources', () => {
	it('joins registers with a dot and details with a semicolon', () => {
		expect(
			formatSources([
				{ source: CADASTRE, details: ['muudetud 17.10.2026'] },
				{ source: FOREST, details: ['inventeeritud 2012–2022', 'inventeeritud 01.01.2012'] },
				{ source: 'Muu', details: [] }
			])
		).toBe(
			'Maa- ja Ruumiamet, katastriregister (muudetud 17.10.2026) · ' +
				'Keskkonnaagentuur, metsaregister (inventeeritud 2012–2022; inventeeritud 01.01.2012) · ' +
				'Muu'
		);
	});
});

describe('ChatStore sources', () => {
	it('collects source events on the answer and leaves them out of the history', async () => {
		const { requests, streamChat } = fakeStreamChat(
			[
				{ type: 'source', source: CADASTRE, detail: 'muudetud 17.10.2026' },
				{ type: 'source', source: FOREST, detail: 'inventeeritud 2012–2022' },
				{ type: 'text', delta: 'Katastriüksusel on 255 eraldist.' },
				{ type: 'done' }
			],
			[{ type: 'text', delta: 'Jah.' }, { type: 'done' }]
		);
		const chat = new ChatStore({ streamChat });

		await chat.send('Räägi katastriüksusest 21401:001:0123');
		expect(chat.messages[1].sources).toEqual([
			{ source: CADASTRE, details: ['muudetud 17.10.2026'] },
			{ source: FOREST, details: ['inventeeritud 2012–2022'] }
		]);

		await chat.send('Kas seal on mände?');
		expect(chat.messages[3].sources).toBeUndefined(); // an answer without tool data
		expect(requests[1]).toEqual({
			messages: [
				{ role: 'user', content: 'Räägi katastriüksusest 21401:001:0123' },
				{ role: 'assistant', content: 'Katastriüksusel on 255 eraldist.' },
				{ role: 'user', content: 'Kas seal on mände?' }
			]
		});
	});
});

describe('ChatStore stands scope', () => {
	it('remembers which scope an answer listed the stands of', async () => {
		const geojson = { type: 'FeatureCollection' as const, features: [] };
		const { streamChat } = fakeStreamChat(
			[
				{
					type: 'map',
					layer: 'parcel',
					scope: 'ky:21401:001:0123',
					cadastral_id: '21401:001:0123',
					geojson,
					highlight: null,
					outline: null
				},
				{
					type: 'map',
					layer: 'stands',
					scope: 'ky:21401:001:0123',
					cadastral_id: '21401:001:0123',
					geojson,
					highlight: null,
					outline: null
				},
				{ type: 'text', delta: 'Eraldised.' }
			],
			[
				{
					type: 'map',
					layer: 'parcel',
					scope: 'ky:10501:001:0003',
					cadastral_id: '10501:001:0003',
					geojson,
					highlight: null,
					outline: null
				},
				{ type: 'text', delta: 'Katastriüksus.' }
			]
		);
		const chat = new ChatStore({ streamChat });
		await chat.send('Millised eraldised on katastriüksusel 21401:001:0123?');
		await chat.send('Räägi katastriüksusest 10501:001:0003');

		expect(chat.messages[1].standsScope).toBe('ky:21401:001:0123');
		expect(chat.messages[3].standsScope).toBeUndefined(); // no stands in this answer
	});

	it("remembers a property's stands, and keeps the property for a stand of its unit", async () => {
		const scope = 'kinnistu:149838';
		const geojson = { type: 'FeatureCollection' as const, features: [] };
		const parcel = {
			type: 'FeatureCollection' as const,
			features: [
				{ type: 'Feature' as const, geometry: null, properties: { cadastral_id: '28401:001:0640' } }
			]
		};
		const base = {
			type: 'map' as const,
			scope,
			cadastral_id: null,
			highlight: null,
			outline: null
		};
		const { streamChat } = fakeStreamChat(
			[
				{ ...base, layer: 'parcel', geojson: parcel },
				{ ...base, layer: 'stands', geojson },
				{ type: 'text', delta: 'Eraldised.' }
			],
			[
				{
					...base,
					layer: 'stand',
					scope: 'ky:28401:001:0640',
					cadastral_id: '28401:001:0640',
					geojson,
					highlight: '1'
				},
				{ type: 'text', delta: 'Koosseis.' }
			]
		);
		const chat = new ChatStore({ streamChat });
		await chat.send('Mis metsa on kinnistul?');
		await chat.send('Mis on eraldise 1 koosseis?');

		expect(chat.messages[1].standsScope).toBe(scope);
		expect(chat.map.scope).toBe(scope);
		expect(chat.map.highlight?.name).toBe('1');
	});
});

describe('ChatStore retry', () => {
	it('asks a failed question again: one question, a fresh answer', async () => {
		const { requests, streamChat } = fakeStreamChat(
			[{ type: 'error', message: 'Keelemudeli teenus andis vea. Proovi uuesti.' }],
			[{ type: 'text', delta: 'Vastus.' }, { type: 'done' }]
		);
		const chat = new ChatStore({ streamChat });
		await chat.send('Mis on boniteet?');
		expect(chat.canRetry).toBe(true);

		await chat.retry();
		expect(chat.messages.map((m) => [m.role, m.content, m.error])).toEqual([
			['user', 'Mis on boniteet?', undefined],
			['assistant', 'Vastus.', undefined]
		]);
		expect(requests[1]).toEqual({ messages: [{ role: 'user', content: 'Mis on boniteet?' }] });
		expect(chat.canRetry).toBe(false);
	});

	it('also retries a failed request (backend down or a non-2xx answer)', async () => {
		const { streamChat } = fakeStreamChat(
			[new ChatRequestError('Server vastas veaga (502). Proovi uuesti.')],
			[{ type: 'text', delta: 'Vastus.' }]
		);
		const chat = new ChatStore({ streamChat });
		await chat.send('Tere');
		expect(chat.messages[1].error).toBe('Server vastas veaga (502). Proovi uuesti.');

		await chat.retry();
		expect(chat.messages).toHaveLength(2);
		expect(chat.messages[1].content).toBe('Vastus.');
	});

	it('keeps the history before the failed question', async () => {
		const { requests, streamChat } = fakeStreamChat(
			[{ type: 'text', delta: 'Esimene vastus.' }],
			[{ type: 'error', message: 'Viga.' }],
			[{ type: 'text', delta: 'Teine vastus.' }]
		);
		const chat = new ChatStore({ streamChat });
		await chat.send('Esimene');
		await chat.send('Teine');
		await chat.retry();

		expect(chat.messages.map((m) => m.content)).toEqual([
			'Esimene',
			'Esimene vastus.',
			'Teine',
			'Teine vastus.'
		]);
		expect(requests[2]).toEqual({
			messages: [
				{ role: 'user', content: 'Esimene' },
				{ role: 'assistant', content: 'Esimene vastus.' },
				{ role: 'user', content: 'Teine' }
			]
		});
	});

	it('does not retry a stopped answer or a good one', async () => {
		const stopped = new ChatStore({
			streamChat: async function* (_request, signal) {
				yield { type: 'text', delta: 'Poo' };
				await new Promise((resolve) => signal?.addEventListener('abort', resolve));
				throw new DOMException('Aborted', 'AbortError');
			}
		});
		const sending = stopped.send('Küsimus');
		await new Promise((resolve) => setTimeout(resolve));
		stopped.stop();
		await sending;
		expect(stopped.messages[1].stopped).toBe(true);
		expect(stopped.canRetry).toBe(false);

		const { streamChat } = fakeStreamChat([{ type: 'text', delta: 'Vastus.' }]);
		const good = new ChatStore({ streamChat });
		await good.send('Küsimus');
		expect(good.canRetry).toBe(false);
	});
});

const ID = '3f0c2b9e-0000-4000-8000-000000000001';
const TITLE = 'Räägi katastriüksusest 21401:001:0123';
const PARCEL = '21401:001:0123';

function conversation(id = ID, title = TITLE): ChatEvent {
	return { type: 'conversation', id, title };
}

/** A fake history API for `open()`, the saved retry and saving measurements; records the calls. */
function fakeHistory(
	conversations: Record<string, Conversation> = {},
	deleteLastTurn: () => Promise<void> = async () => {},
	saveMeasurements: (id: string, measurements: SavedMeasurements) => Promise<void> = async () => {},
	openMap: (
		id: string | null,
		kind: OpenKind,
		cadastralId: string
	) => Promise<SavedMapOpening> = async () => {
		throw new Error('not used');
	}
) {
	const calls: string[] = [];
	const history = {
		async getConversation(id: string) {
			calls.push(`get ${id}`);
			const found = conversations[id];
			if (!found) throw new ApiError('Vestlust ei leitud.', 404);
			return found;
		},
		async deleteLastTurn(id: string) {
			calls.push(`deleteLastTurn ${id}`);
			await deleteLastTurn();
		},
		async saveMeasurements(id: string, measurements: SavedMeasurements) {
			calls.push(`saveMeasurements ${id}`);
			await saveMeasurements(id, measurements);
		},
		async openMapInConversation(id: string | null, kind: OpenKind, cadastralId: string) {
			calls.push(`openMap ${id} ${kind} ${cadastralId}`);
			return openMap(id, kind, cadastralId);
		}
	};
	return { calls, history };
}

function stored(
	messages: Partial<StoredMessage>[],
	map_events: unknown[] = [],
	id = ID,
	measurements: unknown = null
): Conversation {
	return {
		id,
		title: TITLE,
		created_at: '2026-11-15T10:00:00+02:00',
		updated_at: '2026-11-15T10:05:00+02:00',
		messages: messages.map((m, i) => ({
			role: i % 2 === 0 ? 'user' : 'assistant',
			content: '',
			error: null,
			stopped: false,
			sources: [],
			stands_scope: null,
			...m
		})),
		map_events,
		measurements
	};
}

function features(...names: string[]) {
	return {
		type: 'FeatureCollection' as const,
		features: names.map((stand) => ({
			type: 'Feature' as const,
			geometry: { type: 'Polygon', coordinates: [] },
			properties: { stand }
		}))
	};
}

describe('ChatStore saving mode', () => {
	it('starts a saved conversation, then continues it by its ID', async () => {
		const { requests, streamChat } = fakeStreamChat(
			[conversation(), { type: 'text', delta: 'Vastus.' }, { type: 'done' }],
			[conversation(), { type: 'text', delta: 'Teine.' }, { type: 'done' }]
		);
		const updates: ConversationUpdate[] = [];
		const chat = new ChatStore({
			streamChat,
			saving: () => true,
			onConversation: (update) => updates.push(update)
		});

		await chat.send(TITLE);
		expect(requests[0]).toEqual({ conversation_id: null, message: TITLE });
		expect(chat.conversationId).toBe(ID);
		expect(updates).toHaveLength(1);
		expect(updates[0]).toMatchObject({ id: ID, title: TITLE });
		expect(Date.parse(updates[0].updated_at)).not.toBeNaN();

		await chat.send('  Millised eraldised seal on? ');
		expect(requests[1]).toEqual({ conversation_id: ID, message: 'Millised eraldised seal on?' });
		expect(updates).toHaveLength(2); // once per turn, so the list moves it to the top
		expect(chat.messages.map((m) => m.content)).toEqual([
			TITLE,
			'Vastus.',
			'Millised eraldised seal on?',
			'Teine.'
		]);
	});

	it('sends the anonymous shape while not saving', async () => {
		const { requests, streamChat } = fakeStreamChat([{ type: 'text', delta: 'Vastus.' }]);
		const chat = new ChatStore({ streamChat, saving: () => false });
		await chat.send('Tere');
		expect(requests[0]).toEqual({ messages: [{ role: 'user', content: 'Tere' }] });
		expect(chat.conversationId).toBeNull();
	});

	it('keeps an anonymous chat anonymous after logging in; a new chat is saved', async () => {
		const { requests, streamChat } = fakeStreamChat(
			[{ type: 'text', delta: 'Esimene.' }],
			[{ type: 'text', delta: 'Teine.' }],
			[conversation()]
		);
		let loggedIn = false;
		const chat = new ChatStore({ streamChat, saving: () => loggedIn });

		await chat.send('Esimene');
		loggedIn = true;
		await chat.send('Teine');
		expect(requests[1]).toEqual({
			messages: [
				{ role: 'user', content: 'Esimene' },
				{ role: 'assistant', content: 'Esimene.' },
				{ role: 'user', content: 'Teine' }
			]
		});

		chat.reset();
		await chat.send('Kolmas');
		expect(requests[2]).toEqual({ conversation_id: null, message: 'Kolmas' });
	});

	it('titles the chat by the first question until the server names it', async () => {
		let release: () => void = () => {};
		const chat = new ChatStore({
			saving: () => true,
			streamChat: async function* () {
				await new Promise<void>((resolve) => (release = resolve));
				yield conversation(ID, 'Katastriüksus 21401:001:0123');
			}
		});
		expect(chat.title).toBeNull();
		const sending = chat.send(TITLE);
		expect(chat.title).toBe(TITLE);
		await new Promise((resolve) => setTimeout(resolve));
		release();
		await sending;
		expect(chat.title).toBe('Katastriüksus 21401:001:0123');
		chat.reset();
		expect(chat.title).toBeNull();
	});

	it('titles an anonymous chat by its first question', async () => {
		const { streamChat } = fakeStreamChat([{ type: 'text', delta: 'Vastus.' }], []);
		const chat = new ChatStore({ streamChat });
		await chat.send('Mis on boniteet?');
		await chat.send('Ja kõrgus?');
		expect(chat.title).toBe('Mis on boniteet?');
	});

	it('reset clears the conversation ID', async () => {
		const { streamChat } = fakeStreamChat([conversation()]);
		const chat = new ChatStore({ streamChat, saving: () => true });
		await chat.send('Tere');
		expect(chat.conversationId).toBe(ID);
		chat.reset();
		expect(chat.conversationId).toBeNull();
		expect(chat.messages).toEqual([]);
	});

	it('ignores a conversation event read after "Uus vestlus"', async () => {
		let release: () => void = () => {};
		const updates: ConversationUpdate[] = [];
		const chat = new ChatStore({
			saving: () => true,
			onConversation: (update) => updates.push(update),
			streamChat: async function* () {
				await new Promise<void>((resolve) => (release = resolve));
				yield conversation();
			}
		});
		const sending = chat.send('Tere');
		await new Promise((resolve) => setTimeout(resolve));
		chat.reset();
		release();
		await sending;
		expect(chat.conversationId).toBeNull();
		expect(updates).toEqual([]);
	});
});

describe('ChatStore.open', () => {
	it('restores the messages, sources, stands scopes and stop marks', async () => {
		const sources = [
			{ source: 'Keskkonnaagentuur, metsaregister', details: ['inventeeritud 2012'] }
		];
		const { history } = fakeHistory({
			[ID]: stored([
				{ content: TITLE },
				{ content: 'Eraldised: …', sources, stands_scope: `ky:${PARCEL}` },
				{ content: 'Edasi?' },
				{ content: 'Poo', stopped: true },
				{ content: 'Ja siis?' },
				{ content: '', error: 'Vastus jäi pooleli.' }
			])
		});
		const chat = new ChatStore({ history });

		const opening = chat.open(ID);
		expect(chat.loading).toBe(true);
		expect(chat.conversationId).toBe(ID);
		await opening;
		expect(chat.loading).toBe(false);
		expect(chat.title).toBe(TITLE);

		expect(
			chat.messages.map(({ role, content, error, stopped, sources, standsScope }) => ({
				role,
				content,
				error,
				stopped,
				sources,
				standsScope
			}))
		).toEqual([
			{ role: 'user', content: TITLE },
			{ role: 'assistant', content: 'Eraldised: …', sources, standsScope: `ky:${PARCEL}` },
			{ role: 'user', content: 'Edasi?' },
			{ role: 'assistant', content: 'Poo', stopped: true },
			{ role: 'user', content: 'Ja siis?' },
			{ role: 'assistant', content: '', error: 'Vastus jäi pooleli.' }
		]);
		expect(new Set(chat.messages.map((m) => m.id)).size).toBe(6);
		expect(chat.canRetry).toBe(true);
	});

	it('restores the map without opening the panel, skipping invalid events', async () => {
		const { history } = fakeHistory({
			[ID]: stored(
				[{ content: 'Q' }, { content: 'A', stands_scope: `ky:${PARCEL}` }],
				[
					{ layer: 'parcel', cadastral_id: PARCEL, geojson: features(), highlight: null },
					{ layer: 'stands', cadastral_id: PARCEL, geojson: features('1', 'SJ286-14') },
					{ layer: 'stand', cadastral_id: PARCEL, geojson: { type: 'Feature' }, highlight: '1' },
					{
						layer: 'stand',
						cadastral_id: PARCEL,
						geojson: features('SJ286-14'),
						highlight: 'SJ286-14'
					}
				]
			)
		});
		const chat = new ChatStore({ history });
		await chat.open(ID);

		expect(chat.map.scope).toBe(`ky:${PARCEL}`);
		expect(chat.map.parcel).not.toBeNull();
		expect(chat.map.stands?.features).toHaveLength(2);
		expect(chat.map.standsVisible).toBe(true);
		expect(chat.map.highlight?.name).toBe('SJ286-14');
		expect(chat.map.open).toBe(false);
		expect(chat.map.unseen).toBe(true);
		expect(chat.map.fitTarget).toBe('stand');
	});

	it('replaces the chat that was shown, map included', async () => {
		const { history } = fakeHistory({ [ID]: stored([{ content: 'Q' }, { content: 'A' }]) });
		const { streamChat } = fakeStreamChat([
			{
				type: 'map',
				layer: 'parcel',
				scope: `ky:${PARCEL}`,
				cadastral_id: PARCEL,
				geojson: features(),
				highlight: null,
				outline: null
			},
			{ type: 'text', delta: 'Vana.' }
		]);
		const chat = new ChatStore({ streamChat, history });
		await chat.send('Vana küsimus');
		await chat.open(ID);
		expect(chat.messages.map((m) => m.content)).toEqual(['Q', 'A']);
		expect(chat.map.scope).toBeNull();
	});

	it('ignores a stale result when another chat was opened meanwhile', async () => {
		const other = '3f0c2b9e-0000-4000-8000-000000000002';
		let releaseFirst: () => void = () => {};
		const history = {
			async getConversation(id: string) {
				if (id === ID) await new Promise<void>((resolve) => (releaseFirst = resolve));
				return stored([{ content: `Q ${id}` }, { content: 'A' }], [], id);
			},
			async deleteLastTurn() {},
			async saveMeasurements() {},
			async openMapInConversation(): Promise<SavedMapOpening> {
				throw new Error('not used');
			}
		};
		const chat = new ChatStore({ history });

		const first = chat.open(ID);
		await chat.open(other);
		releaseFirst();
		await first;
		expect(chat.conversationId).toBe(other);
		expect(chat.messages[0].content).toBe(`Q ${other}`);
		expect(chat.loading).toBe(false);
	});

	it('ignores a stale result after "Uus vestlus"', async () => {
		let release: () => void = () => {};
		const history = {
			async getConversation(id: string) {
				await new Promise<void>((resolve) => (release = resolve));
				return stored([{ content: 'Q' }, { content: 'A' }], [], id);
			},
			async deleteLastTurn() {},
			async saveMeasurements() {},
			async openMapInConversation(): Promise<SavedMapOpening> {
				throw new Error('not used');
			}
		};
		const chat = new ChatStore({ history });
		const opening = chat.open(ID);
		chat.reset();
		release();
		await opening;
		expect(chat.messages).toEqual([]);
		expect(chat.conversationId).toBeNull();
	});

	it('throws "Vestlust ei leitud." for a missing conversation', async () => {
		const chat = new ChatStore({ history: fakeHistory().history });
		const error = await chat.open(ID).catch((e) => e);
		expect(error).toBeInstanceOf(ChatRequestError);
		expect(error).toMatchObject({ message: 'Vestlust ei leitud.', status: 404 });
		expect(chat.conversationId).toBeNull();
		expect(chat.loading).toBe(false);
	});

	it('continues an opened chat in it', async () => {
		const { history } = fakeHistory({ [ID]: stored([{ content: 'Q' }, { content: 'A' }]) });
		const { requests, streamChat } = fakeStreamChat([conversation()]);
		const chat = new ChatStore({ history, streamChat, saving: () => true });
		await chat.open(ID);
		await chat.send('Edasi');
		expect(requests[0]).toEqual({ conversation_id: ID, message: 'Edasi' });
	});
});

describe('ChatStore map notes (spec 15 §5.4)', () => {
	const PROPERTY = 'kinnistu:5765750';
	const NOTE = 'Kaardil: kinnistu 5765750 (Surju metskond 4 · 1 katastriüksus)';
	const outlines = {
		type: 'FeatureCollection' as const,
		features: [
			{
				type: 'Feature' as const,
				geometry: { type: 'Polygon', coordinates: [] },
				properties: { cadastral_id: PARCEL }
			}
		]
	};
	const parcel = { layer: 'parcel', scope: PROPERTY, cadastral_id: null, geojson: outlines };
	const boundary = { layer: 'property', scope: PROPERTY, cadastral_id: null, geojson: outlines };

	it('open() keeps a map note and replays its events', async () => {
		const sources = [{ source: CADASTRE, details: ['muudetud 03.11.2026'] }];
		const { history } = fakeHistory({
			[ID]: stored(
				[
					{ role: 'user', content: 'Tere' },
					{ role: 'assistant', content: 'Tere!' },
					{ role: 'map', content: NOTE, sources }
				],
				[parcel, boundary]
			)
		});
		const chat = new ChatStore({ history });
		await chat.open(ID);

		expect(
			chat.messages.map(({ role, content, sources, stored }) => [role, content, sources, stored])
		).toEqual([
			['user', 'Tere', undefined, undefined],
			['assistant', 'Tere!', undefined, true],
			['map', NOTE, sources, undefined]
		]);
		expect(chat.map.scope).toBe(PROPERTY);
		expect([...chat.map.units]).toEqual([PARCEL]);
	});

	it('a note after a failed answer ends its retry (as the backend)', async () => {
		const { history } = fakeHistory({
			[ID]: stored(
				[
					{ role: 'user', content: 'Mis siin kasvab?' },
					{ role: 'assistant', content: '', error: 'Viga' },
					{ role: 'map', content: NOTE }
				],
				[parcel]
			)
		});
		const chat = new ChatStore({ history });
		await chat.open(ID);
		expect(chat.canRetry).toBe(false);
	});

	it('an anonymous question takes the newest note along as one context line', async () => {
		const { requests, streamChat } = fakeStreamChat(
			[{ type: 'text', delta: 'Kuused.' }, { type: 'done' }],
			[{ type: 'done' }]
		);
		const chat = new ChatStore({ streamChat });
		const event = toMapEvent(parcel)!;
		chat.messages.push({ id: 100, role: 'map', content: NOTE, mapEvents: [event] });

		await chat.send('Mis siin kasvab?');
		await chat.send('Ja veel?');

		expect(requests).toEqual([
			{
				messages: [
					{
						role: 'user',
						content: `(Kasutaja avas kaardil kinnistu 5765750, katastriüksus ${PARCEL}.)
Mis siin kasvab?`
					}
				]
			},
			{
				// The note is older than the last answer now; the stored question stays plain.
				messages: [
					{ role: 'user', content: 'Mis siin kasvab?' },
					{ role: 'assistant', content: 'Kuused.' },
					{ role: 'user', content: 'Ja veel?' }
				]
			}
		]);
	});
});

describe('ChatStore.openOnMap (spec 15 §5.5)', () => {
	const PROPERTY = 'kinnistu:5765750';
	const NOTE = 'Kaardil: kinnistu 5765750 (Surju metskond 4 · 1 katastriüksus)';
	const outlines = {
		type: 'FeatureCollection' as const,
		features: [
			{
				type: 'Feature' as const,
				geometry: { type: 'Polygon', coordinates: [] },
				properties: { cadastral_id: PARCEL }
			}
		]
	};
	const OPENING: MapOpening = {
		events: [
			{ layer: 'parcel', scope: PROPERTY, cadastral_id: null, geojson: outlines },
			{ layer: 'property', scope: PROPERTY, cadastral_id: null, geojson: outlines },
			{ layer: 'nonsense' }
		],
		title: NOTE,
		citations: [{ source: CADASTRE, detail: 'muudetud 03.11.2026' }]
	};
	const empty = async () => ({ type: 'FeatureCollection' as const, features: [] });
	/** The map's loaders: the property's stands, no nature protection or notifications. */
	const mapFetchers = {
		propertyStands: async () => features('1', '2'),
		land: {
			unit: empty,
			property: empty,
			notifications: empty,
			propertyNotifications: empty
		}
	};
	const settle = () => new Promise((resolve) => setTimeout(resolve));

	function anonymous(fetchOpenMap: FetchOpenMap = async () => OPENING) {
		const opened: string[] = [];
		const chat = new ChatStore({
			mapFetchers,
			fetchOpenMap: async (kind, id) => {
				opened.push(`${kind} ${id}`);
				return fetchOpenMap(kind, id);
			}
		});
		return { chat, opened };
	}

	it('anonymous: gets the opening, keeps the note in the page and opens the map', async () => {
		const { chat, opened } = anonymous();
		expect(await chat.openOnMap({ kind: 'property', cadastralId: PARCEL })).toBeNull();

		expect(opened).toEqual([`property ${PARCEL}`]);
		expect(chat.conversationId).toBeNull();
		expect(chat.messages).toHaveLength(1);
		const [note] = chat.messages;
		expect(note).toMatchObject({
			role: 'map',
			content: NOTE,
			sources: [{ source: CADASTRE, details: ['muudetud 03.11.2026'] }]
		});
		// The invalid event is dropped.
		expect(note.mapEvents?.map((e) => e.layer)).toEqual(['parcel', 'property']);
		expect(chat.title).toBe('kinnistu 5765750 (Surju metskond 4 · 1 katastriüksus)');

		expect(chat.map.scope).toBe(PROPERTY);
		expect(chat.map.open).toBe(true);
		expect(chat.map.standsVisible).toBe(true);
		await settle();
		expect(chat.map.stands?.features).toHaveLength(2);
	});

	it('anonymous: the next question takes the note along', async () => {
		const { requests, streamChat } = fakeStreamChat([{ type: 'done' }]);
		const chat = new ChatStore({ streamChat, mapFetchers, fetchOpenMap: async () => OPENING });
		await chat.openOnMap({ kind: 'property', cadastralId: PARCEL });
		await chat.send('Mis siin kasvab?');
		expect(requests).toEqual([
			{
				messages: [
					{
						role: 'user',
						content: `(Kasutaja avas kaardil kinnistu 5765750, katastriüksus ${PARCEL}.)\nMis siin kasvab?`
					}
				]
			}
		]);
	});

	it('saved: stores the note, and a new chat gets its ID', async () => {
		const updates: ConversationUpdate[] = [];
		const { calls, history } = fakeHistory({}, undefined, undefined, async (id) => ({
			...OPENING,
			conversation: { id: id ?? ID, title: 'kinnistu 5765750 (…)' }
		}));
		const { requests, streamChat } = fakeStreamChat([{ type: 'done' }]);
		const chat = new ChatStore({
			history,
			streamChat,
			mapFetchers,
			saving: () => true,
			onConversation: (update) => updates.push(update)
		});

		expect(await chat.openOnMap({ kind: 'unit', cadastralId: PARCEL })).toBeNull();
		expect(calls).toEqual([`openMap null unit ${PARCEL}`]);
		expect(chat.conversationId).toBe(ID);
		expect(updates.map(({ id, title }) => [id, title])).toEqual([[ID, 'kinnistu 5765750 (…)']]);
		expect(chat.title).toBe('kinnistu 5765750 (…)');
		expect(chat.messages.map((m) => [m.role, m.content])).toEqual([['map', NOTE]]);
		expect(chat.map.open).toBe(true);

		// The chat goes on in saved mode, and a second opening goes to the same chat.
		await chat.send('Mis siin kasvab?');
		expect(requests).toEqual([{ conversation_id: ID, message: 'Mis siin kasvab?' }]);
		await chat.openOnMap({ kind: 'property', cadastralId: PARCEL });
		expect(calls.at(-1)).toBe(`openMap ${ID} property ${PARCEL}`);
	});

	it('an anonymous chat stays anonymous after logging in', async () => {
		let loggedIn = false;
		const { calls, history } = fakeHistory();
		const opened: string[] = [];
		const chat = new ChatStore({
			history,
			mapFetchers,
			saving: () => loggedIn,
			fetchOpenMap: async (kind) => {
				opened.push(kind);
				return OPENING;
			}
		});
		await chat.openOnMap({ kind: 'unit', cadastralId: PARCEL });
		loggedIn = true;
		await chat.openOnMap({ kind: 'property', cadastralId: PARCEL });
		expect(opened).toEqual(['unit', 'property']);
		expect(calls).toEqual([]);
	});

	it('changes nothing on an error, and returns its text', async () => {
		const { chat } = anonymous(async () => {
			throw new ApiError('Katastriüksusel pole kinnistut.', 404);
		});
		expect(await chat.openOnMap({ kind: 'property', cadastralId: PARCEL })).toBe(
			'Katastriüksusel pole kinnistut.'
		);
		expect(chat.messages).toEqual([]);
		expect(chat.map.scope).toBeNull();
		expect(chat.map.open).toBe(false);
		expect(chat.openingMap).toBe(false);

		// The mode isn't fixed by a failed opening.
		const { history } = fakeHistory({}, undefined, undefined, async () => {
			throw new ApiError('Serveriga ei saanud ühendust. Kas taustateenus töötab?');
		});
		const saved = new ChatStore({ history, mapFetchers, saving: () => true });
		expect(await saved.openOnMap({ kind: 'unit', cadastralId: PARCEL })).toBe(MSG_UNREACHABLE);
		expect(saved.conversationId).toBeNull();
	});

	it('is refused while an answer streams', async () => {
		let release = () => {};
		const streamChat: StreamChat = async function* () {
			await new Promise<void>((resolve) => (release = resolve));
			yield { type: 'done' };
		};
		const opened: string[] = [];
		const chat = new ChatStore({
			streamChat,
			mapFetchers,
			fetchOpenMap: async (kind) => {
				opened.push(kind);
				return OPENING;
			}
		});
		const sending = chat.send('Tere');
		expect(await chat.openOnMap({ kind: 'unit', cadastralId: PARCEL })).toBe(MSG_BUSY);
		release();
		await sending;
		expect(opened).toEqual([]);
		expect(chat.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
	});

	it('sends no question while an opening is on its way', async () => {
		const { requests, streamChat } = fakeStreamChat([{ type: 'done' }]);
		const chat = new ChatStore({ streamChat, mapFetchers, fetchOpenMap: async () => OPENING });
		const pending = chat.openOnMap({ kind: 'unit', cadastralId: PARCEL });
		expect(chat.openingMap).toBe(true);
		await chat.send('Tere');
		await pending;
		expect(requests).toEqual([]);
		expect(chat.messages.map((m) => m.role)).toEqual(['map']);
	});

	it('drops an opening that arrives after "Uus vestlus"', async () => {
		const { chat } = anonymous();
		const pending = chat.openOnMap({ kind: 'unit', cadastralId: PARCEL });
		chat.reset();
		expect(await pending).toBeNull();
		expect(chat.messages).toEqual([]);
		expect(chat.map.scope).toBeNull();
	});
});

describe('ChatStore saved retry', () => {
	it('deletes the failed turn on the server first, then asks again', async () => {
		const { calls, history } = fakeHistory({
			[ID]: stored([{ content: 'Q' }, { content: '', error: 'Vastus jäi pooleli.' }])
		});
		const { requests, streamChat } = fakeStreamChat([
			conversation(),
			{ type: 'text', delta: 'Vastus.' }
		]);
		const sendAfterDelete: StreamChat = (request, signal) => {
			calls.push('send');
			return streamChat(request, signal);
		};
		const chat = new ChatStore({ history, streamChat: sendAfterDelete, saving: () => true });
		await chat.open(ID);

		await chat.retry();
		expect(calls).toEqual([`get ${ID}`, `deleteLastTurn ${ID}`, 'send']);
		expect(requests).toEqual([{ conversation_id: ID, message: 'Q' }]);
		expect(chat.messages.map((m) => [m.content, m.error])).toEqual([
			['Q', undefined],
			['Vastus.', undefined]
		]);
	});

	it('shows the error of the delete on the answer and sends nothing when it fails', async () => {
		const { history } = fakeHistory(
			{ [ID]: stored([{ content: 'Q' }, { content: '', error: 'Keelemudeli teenus andis vea.' }]) },
			() => Promise.reject(new ApiError('Viimast vastust ei saa uuesti küsida.', 409))
		);
		const { requests, streamChat } = fakeStreamChat();
		const chat = new ChatStore({ history, streamChat, saving: () => true });
		await chat.open(ID);

		await chat.retry();
		expect(requests).toEqual([]);
		expect(chat.messages).toHaveLength(2);
		expect(chat.messages[1].error).toBe('Viimast vastust ei saa uuesti küsida.');
	});

	it('just asks again when the server never stored the failed turn', async () => {
		const { calls, history } = fakeHistory({ [ID]: stored([{ content: 'Q' }, { content: 'A' }]) });
		const { requests, streamChat } = fakeStreamChat(
			[new ChatRequestError('Serveriga ei saanud ühendust. Kas taustateenus töötab?')],
			[conversation(), { type: 'text', delta: 'Vastus.' }]
		);
		const chat = new ChatStore({ history, streamChat, saving: () => true });
		await chat.open(ID);
		await chat.send('Teine');
		expect(chat.canRetry).toBe(true);

		await chat.retry();
		expect(calls).toEqual([`get ${ID}`]); // no deleteLastTurn
		expect(requests[1]).toEqual({ conversation_id: ID, message: 'Teine' });
		expect(chat.messages.map((m) => m.content)).toEqual(['Q', 'A', 'Teine', 'Vastus.']);
	});

	it('deletes a turn that failed mid-answer in this session', async () => {
		const { calls, history } = fakeHistory();
		const { streamChat } = fakeStreamChat(
			[conversation(), { type: 'error', message: 'Keelemudeli teenus andis vea.' }],
			[conversation(), { type: 'text', delta: 'Vastus.' }]
		);
		const chat = new ChatStore({ history, streamChat, saving: () => true });
		await chat.send('Q');
		await chat.retry();
		expect(calls).toEqual([`deleteLastTurn ${ID}`]);
		expect(chat.messages.map((m) => m.content)).toEqual(['Q', 'Vastus.']);
	});
});

describe('ChatStore measurements (spec 11)', () => {
	const OTHER = '3f0c2b9e-0000-4000-8000-000000000002';
	const UNIT_B = '10501:001:0003';
	const P1: [number, number] = [26, 58];
	const P2: [number, number] = [26, 58.01];
	const P3: [number, number] = [26.01, 58];

	function parcelEvent(cadastral_id = PARCEL) {
		return { layer: 'parcel', cadastral_id, geojson: features(), highlight: null };
	}

	/** A live `map` event of unit `cadastral_id`. */
	function liveMap(layer: 'parcel' | 'stands', cadastral_id: string): ChatEvent {
		const scope = `ky:${cadastral_id}`;
		return {
			type: 'map',
			layer,
			scope,
			cadastral_id,
			geojson: features(),
			highlight: null,
			outline: null
		};
	}

	/** Two saved chats: A (`ID`) about `PARCEL`, B (`OTHER`) about `UNIT_B`. */
	function chats(measurements: unknown = null) {
		return {
			[ID]: stored([{ content: 'Q' }, { content: 'A' }], [parcelEvent()], ID, measurements),
			[OTHER]: stored([{ content: 'Q' }, { content: 'B' }], [parcelEvent(UNIT_B)], OTHER)
		};
	}

	/** A save the test answers by hand. */
	interface Save {
		id: string;
		measurements: SavedMeasurements;
		resolve: () => void;
		reject: (error: Error) => void;
	}

	/** Saves the test answers by hand, in the order they were made. */
	function manualSaves() {
		const saves: Save[] = [];
		const saveMeasurements = (id: string, measurements: SavedMeasurements) =>
			new Promise<void>((resolve, reject) => saves.push({ id, measurements, resolve, reject }));
		return { saves, saveMeasurements };
	}

	/** A store in saved mode over `chats()` whose saves the test answers. */
	function savedChat(measurements: unknown = null, streamChat?: StreamChat) {
		const { saves, saveMeasurements } = manualSaves();
		const { calls, history } = fakeHistory(chats(measurements), undefined, saveMeasurements);
		const chat = new ChatStore({ history, streamChat, saving: () => true });
		return { chat, calls, saves };
	}

	/** Draw a line from P1 to `to`. */
	function measure(chat: ChatStore, to = P2) {
		chat.map.setTool('measure');
		chat.map.addLinePoint(P1);
		chat.map.addLinePoint(to);
	}

	const lines = (chat: ChatStore) => chat.map.measurements.map(({ points }) => points);
	const settle = () => new Promise((resolve) => setTimeout(resolve));

	it('saves a change with the open chat, and shows it again when the chat is reopened', async () => {
		const { calls, history } = fakeHistory(chats());
		const chat = new ChatStore({ history });
		await chat.open(ID);
		measure(chat);
		expect(calls).toEqual([`get ${ID}`, `saveMeasurements ${ID}`]);

		await chat.open(OTHER);
		expect(chat.map.measurements).toEqual([]);
		await chat.open(ID); // the server's copy is still null here
		expect(lines(chat)).toEqual([[P1, P2]]);
		expect(chat.map.measurements[0].meters).toBeGreaterThan(1000);
		expect(calls.filter((call) => call.startsWith('save'))).toHaveLength(1); // none on open
	});

	it('shows the latest set on reopening while its save is still on its way', async () => {
		const { chat, saves } = savedChat();
		await chat.open(ID);
		measure(chat);
		chat.map.startDrag({ kind: 'line', id: chat.map.measurements[0].id, index: 1 });
		chat.map.dragTo(P3);
		chat.map.endDrag(); // waits for the first save
		await chat.open(OTHER);
		await chat.open(ID);
		expect(lines(chat)).toEqual([[P1, P3]]);

		// The queue went on meanwhile: the waiting set goes out for A when the first is done.
		expect(saves).toHaveLength(1);
		saves[0].resolve();
		await settle();
		expect(saves.map((save) => save.id)).toEqual([ID, ID]);
		expect(saves[1].measurements.lines).toEqual([{ points: [P1, P3] }]);
	});

	it('sends a burst of changes in at most two saves, the last with the final set', async () => {
		const { chat, saves } = savedChat();
		await chat.open(ID);
		measure(chat);
		measure(chat, P3);
		measure(chat);
		chat.map.removeMeasurement(chat.map.measurements[0].id);
		expect(saves).toHaveLength(1);
		expect(saves[0].measurements.lines).toHaveLength(1);

		saves[0].resolve();
		await settle();
		expect(saves).toHaveLength(2);
		expect(saves[1].measurements).toEqual(chat.map.savedMeasurements());
		expect(saves[1].measurements).toEqual({
			version: 3,
			scope: `ky:${PARCEL}`,
			lines: [{ points: [P1, P3] }, { points: [P1, P2] }],
			areas: [],
			notes: []
		});
		saves[1].resolve();
		await settle();
		expect(saves).toHaveLength(2);
	});

	it('shows an error when a save fails, until a save succeeds', async () => {
		const { chat, saves } = savedChat();
		await chat.open(ID);
		measure(chat);
		saves[0].reject(new ApiError(MSG_UNREACHABLE));
		await settle();
		expect(chat.map.measurementsSaveError).toBe(MSG_MEASUREMENTS_NOT_SAVED);
		expect(lines(chat)).toHaveLength(1); // kept on the map

		measure(chat, P3); // the whole set again
		expect(saves[1].measurements.lines).toHaveLength(2);
		saves[1].resolve();
		await settle();
		expect(chat.map.measurementsSaveError).toBeNull();
	});

	it('clears the error on opening a chat and on "Uus vestlus"', async () => {
		const { chat, saves } = savedChat();
		await chat.open(ID);
		measure(chat);
		saves[0].reject(new ApiError('Server vastas veaga (500). Proovi uuesti.', 500));
		await settle();
		expect(chat.map.measurementsSaveError).toBe(MSG_MEASUREMENTS_NOT_SAVED);
		await chat.open(OTHER);
		expect(chat.map.measurementsSaveError).toBeNull();

		await chat.open(ID);
		expect(lines(chat)).toEqual([[P1, P2]]); // the failed set, from this page
		measure(chat, P3);
		saves[1].reject(new ApiError(MSG_UNREACHABLE));
		await settle();
		chat.reset();
		expect(chat.map.measurementsSaveError).toBeNull();
	});

	it("doesn't show another chat's failed save", async () => {
		const { chat, saves } = savedChat();
		await chat.open(ID);
		measure(chat);
		await chat.open(OTHER);
		saves[0].reject(new ApiError(MSG_UNREACHABLE));
		await settle();
		expect(chat.map.measurementsSaveError).toBeNull();
	});

	it.each([
		['the chat was deleted', new ApiError('Vestlust ei leitud.', 404)],
		['the user logged out', new ApiError('Palun logi sisse.', 401)]
	])('shows no error when %s', async (_, error) => {
		const { chat, saves } = savedChat();
		await chat.open(ID);
		measure(chat);
		saves[0].reject(error);
		await settle();
		expect(chat.map.measurementsSaveError).toBeNull();
	});

	it('never saves in an anonymous chat', async () => {
		const { calls, history } = fakeHistory();
		const { streamChat } = fakeStreamChat([
			liveMap('parcel', PARCEL),
			{ type: 'text', delta: 'A.' }
		]);
		const chat = new ChatStore({ history, streamChat, saving: () => false });
		await chat.send('Räägi katastriüksusest');
		measure(chat);
		chat.map.clearMeasurements();
		expect(chat.map.scope).toBe(`ky:${PARCEL}`);
		expect(calls).toEqual([]);
	});

	it('saves the empty set when a live answer switches the scope', async () => {
		const { streamChat } = fakeStreamChat(
			[conversation(), liveMap('stands', PARCEL), { type: 'text', delta: 'A.' }],
			[conversation(), liveMap('parcel', UNIT_B), { type: 'text', delta: 'B.' }],
			[conversation(), liveMap('parcel', PARCEL), { type: 'text', delta: 'A.' }]
		);
		const { chat, saves } = savedChat(null, streamChat);
		await chat.open(ID);
		measure(chat);
		saves[0].resolve();

		await chat.send('Millised eraldised seal on?'); // same scope: nothing to save
		await settle();
		expect(saves).toHaveLength(1);
		expect(lines(chat)).toHaveLength(1);

		await chat.send('Räägi katastriüksusest 10501:001:0003');
		expect(chat.map.measurements).toEqual([]);
		expect(saves).toHaveLength(2);
		expect(saves[1].measurements).toEqual({
			version: 3,
			scope: `ky:${UNIT_B}`,
			lines: [],
			areas: [],
			notes: []
		});
		saves[1].resolve();

		await chat.send('Ja 21401:001:0123?'); // nothing was measured: nothing to save
		await settle();
		expect(saves).toHaveLength(2);
		await chat.open(OTHER);
		await chat.open(ID);
		expect(chat.map.measurements).toEqual([]); // the empty set wins
	});

	it('saves the empty set when an opening switches the scope (spec 15)', async () => {
		const { saves, saveMeasurements } = manualSaves();
		const outline = {
			type: 'FeatureCollection' as const,
			features: [
				{
					type: 'Feature' as const,
					geometry: null,
					properties: { cadastral_id: UNIT_B }
				}
			]
		};
		const { calls, history } = fakeHistory(chats(), undefined, saveMeasurements, async (id) => ({
			conversation: { id: id!, title: TITLE },
			title: `Kaardil: katastriüksus ${UNIT_B}`,
			events: [{ layer: 'parcel', scope: `ky:${UNIT_B}`, cadastral_id: UNIT_B, geojson: outline }],
			citations: []
		}));
		const chat = new ChatStore({ history, saving: () => true });
		await chat.open(ID);
		measure(chat);
		saves[0].resolve();
		await settle();

		expect(await chat.openOnMap({ kind: 'unit', cadastralId: UNIT_B })).toBeNull();
		expect(calls).toContain(`openMap ${ID} unit ${UNIT_B}`);
		expect(chat.map.scope).toBe(`ky:${UNIT_B}`);
		expect(chat.map.measurements).toEqual([]);
		expect(saves).toHaveLength(2);
		expect(saves[1].measurements).toMatchObject({ scope: `ky:${UNIT_B}`, lines: [] });
	});

	/** Place a note at `at` with `text`. */
	function note(chat: ChatStore, text = 'tormimurd', at = P1) {
		chat.map.placeNote(at);
		expect(chat.map.saveDraftNote(text)).toBe(true);
	}

	const notes = (chat: ChatStore) => chat.map.notes.map(({ text }) => text);

	it('saves the empty set when a live answer switches the scope with only notes', async () => {
		const { streamChat } = fakeStreamChat(
			[conversation(), liveMap('parcel', UNIT_B), { type: 'text', delta: 'B.' }],
			[conversation(), liveMap('parcel', PARCEL), { type: 'text', delta: 'A.' }]
		);
		const { chat, saves } = savedChat(null, streamChat);
		await chat.open(ID);
		note(chat);
		expect(saves).toHaveLength(1);
		expect(saves[0].measurements).toMatchObject({ lines: [], areas: [], notes: [{ point: P1 }] });
		saves[0].resolve();

		await chat.send('Räägi katastriüksusest 10501:001:0003');
		expect(chat.map.notes).toEqual([]);
		expect(saves).toHaveLength(2);
		expect(saves[1].measurements).toEqual({
			version: 3,
			scope: `ky:${UNIT_B}`,
			lines: [],
			areas: [],
			notes: []
		});
		saves[1].resolve();
		await chat.send('Ja 21401:001:0123?');
		await settle();
		expect(saves).toHaveLength(2); // nothing was on the map
	});

	it('restores the notes of a reopened chat from its latest set', async () => {
		const { chat, saves } = savedChat();
		await chat.open(ID);
		note(chat, 'üks');
		note(chat, 'kaks', P2);
		await chat.open(OTHER);
		expect(chat.map.notes).toEqual([]);
		await chat.open(ID); // the server's copy is still null: the saves wait
		expect(notes(chat)).toEqual(['üks', 'kaks']);
		expect(saves).toHaveLength(1);
	});

	it("restores the notes from the server's copy in a fresh store", async () => {
		const server = toSaved(
			`ky:${PARCEL}`,
			[],
			[],
			[
				{
					id: 1,
					point: P1,
					text: 'tormimurd\nkevadel',
					created: '2026-11-24T09:12:03.512Z',
					edited: null
				}
			]
		);
		const { chat, saves } = savedChat(JSON.parse(JSON.stringify(server)));
		await chat.open(ID);
		expect(notes(chat)).toEqual(['tormimurd\nkevadel']);
		expect(chat.map.notes[0].point).toEqual(P1);
		expect(saves).toEqual([]);
	});

	it('restores from the server in a fresh store, and saves nothing on opening', async () => {
		const line = { ...makeLine(1, [P1, P2]), meters: 0 };
		const server = toSaved(`ky:${PARCEL}`, [line], [], []);
		const { chat, saves } = savedChat(JSON.parse(JSON.stringify(server)));
		await chat.open(ID);
		expect(lines(chat)).toEqual([[P1, P2]]);
		expect(chat.map.measurements[0].meters).toBeGreaterThan(1000); // measured again
		expect(saves).toEqual([]);
	});

	it('restores a chat saved before spec 12 (version 1) from the server', async () => {
		const server = { version: 1, scope: `ky:${PARCEL}`, lines: [{ from: P1, to: P2 }], areas: [] };
		const { chat, saves } = savedChat(server);
		await chat.open(ID);
		expect(lines(chat)).toEqual([[P1, P2]]);
		expect(chat.map.measurements[0].meters).toBeGreaterThan(1000);
		expect(saves).toEqual([]);
	});

	it('restores nothing from the server for another scope than the map shows', async () => {
		const server = toSaved(`ky:${UNIT_B}`, [makeLine(1, [P1, P2])], [], []);
		const { chat, saves } = savedChat(server);
		await chat.open(ID);
		expect(chat.map.scope).toBe(`ky:${PARCEL}`);
		expect(chat.map.measurements).toEqual([]);
		expect(saves).toEqual([]);
	});

	it('saves nothing while replaying a chat whose map switched scope', async () => {
		const { saves, saveMeasurements } = manualSaves();
		const { history } = fakeHistory(
			{
				[ID]: stored(
					[{ content: 'Q' }, { content: 'A' }],
					[parcelEvent(UNIT_B), parcelEvent()],
					ID,
					toSaved(`ky:${PARCEL}`, [makeLine(1, [P1, P2])], [], [])
				)
			},
			undefined,
			saveMeasurements
		);
		const chat = new ChatStore({ history, saving: () => true });
		measure(chat); // no scope, no chat: nothing to save
		await chat.open(ID);
		expect(lines(chat)).toHaveLength(1);
		expect(saves).toEqual([]);
	});

	it('shows nothing after "Eemalda kõik" while that save is on its way', async () => {
		const server = toSaved(`ky:${PARCEL}`, [makeLine(1, [P1, P2])], [], []);
		const { chat, saves } = savedChat(server);
		await chat.open(ID);
		expect(lines(chat)).toHaveLength(1);
		chat.map.clearMeasurements();
		expect(saves).toHaveLength(1);
		expect(saves[0].measurements).toMatchObject({ lines: [], areas: [] });

		await chat.open(OTHER);
		await chat.open(ID); // the server still has the line
		expect(chat.map.measurements).toEqual([]);
	});
});

describe('ChatStore locked while a track records (spec 15 §7.4)', () => {
	const M_PER_DEG = (6371008.8 * Math.PI) / 180;
	const north = (m: number): LonLat => [26, 58 + m / M_PER_DEG];

	/** An anonymous chat whose answer failed, the map open and a track recording. */
	async function recording() {
		const { requests, streamChat } = fakeStreamChat([new Error('katki')], []);
		const opened: string[] = [];
		const { calls, history } = fakeHistory({ [ID]: stored([{ content: 'Tere' }]) });
		const chat = new ChatStore({
			streamChat,
			history,
			fetchOpenMap: async (kind, id) => {
				opened.push(`${kind} ${id}`);
				throw new Error('not used');
			}
		});
		await chat.send('Mis on boniteet?');
		expect(chat.canRetry).toBe(true);
		chat.map.show();
		chat.map.chooseLineTool('path');
		chat.map.startTrack(north(0));
		chat.map.addTrackFix(north(10));
		return { chat, requests, opened, calls };
	}

	it('locks while recording or paused, not before or after', async () => {
		const { chat } = await recording();
		expect(chat.locked).toBe(true);
		chat.map.pauseTrack();
		expect(chat.locked).toBe(true);
		chat.map.finishLine();
		expect(chat.locked).toBe(false);

		chat.map.chooseLineTool('path');
		chat.map.startTrack(north(20));
		expect(chat.locked).toBe(true);
		chat.map.cancelLine();
		expect(chat.locked).toBe(false);
	});

	it('send, retry, openOnMap, open, reset and closing the map do nothing', async () => {
		const { chat, requests, opened, calls } = await recording();
		const before = JSON.parse(JSON.stringify(chat.messages));

		await chat.send('Veel üks küsimus');
		await chat.retry();
		expect(await chat.openOnMap({ kind: 'unit', cadastralId: PARCEL })).toBe(MSG_TRACK_LOCKED);
		await chat.open(ID);
		chat.reset();
		chat.map.close();

		expect(requests).toHaveLength(1); // only the first question
		expect(opened).toEqual([]);
		expect(calls).toEqual([]);
		expect(JSON.parse(JSON.stringify(chat.messages))).toEqual(before);
		expect(chat.map.open).toBe(true);
		expect(chat.map.recording).toBe(true);

		chat.map.finishLine(); // unlocked: they work again
		chat.reset();
		expect(chat.messages).toEqual([]);
	});
});
