import { describe, expect, it } from 'vitest';
import type { Conversation, StoredMessage } from '../history/api';
import { ApiError } from '../http';
import { ChatRequestError } from './api';
import {
	addSource,
	ChatStore,
	formatSources,
	type ConversationUpdate,
	type StreamChat
} from './store.svelte';
import type { ChatEvent, ChatRequest } from './types';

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

/** A fake history API for `open()` and the saved retry; records the calls. */
function fakeHistory(
	conversations: Record<string, Conversation> = {},
	deleteLastTurn: () => Promise<void> = async () => {}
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
		}
	};
	return { calls, history };
}

function stored(
	messages: Partial<StoredMessage>[],
	map_events: unknown[] = [],
	id = ID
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
		map_events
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
			async deleteLastTurn() {}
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
			async deleteLastTurn() {}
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
