import { describe, expect, it } from 'vitest';
import { ChatRequestError } from './api';
import { addSource, ChatStore, formatSources, type StreamChat } from './store.svelte';
import type { ChatEvent, ChatMessage } from './types';

const CADASTRE = 'Maa- ja Ruumiamet, katastriregister';
const FOREST = 'Keskkonnaagentuur, metsaregister';

/**
 * A fake `streamChat` that answers each request with the next script (an Error in it is
 * thrown, like a failed request); records the history it was sent.
 */
function fakeStreamChat(...scripts: (ChatEvent | Error)[][]) {
	const requests: ChatMessage[][] = [];
	const streamChat: StreamChat = async function* (messages) {
		requests.push(messages);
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
		const chat = new ChatStore(streamChat);

		await chat.send('Räägi katastriüksusest 21401:001:0123');
		expect(chat.messages[1].sources).toEqual([
			{ source: CADASTRE, details: ['muudetud 17.10.2026'] },
			{ source: FOREST, details: ['inventeeritud 2012–2022'] }
		]);

		await chat.send('Kas seal on mände?');
		expect(chat.messages[3].sources).toBeUndefined(); // an answer without tool data
		expect(requests[1]).toEqual([
			{ role: 'user', content: 'Räägi katastriüksusest 21401:001:0123' },
			{ role: 'assistant', content: 'Katastriüksusel on 255 eraldist.' },
			{ role: 'user', content: 'Kas seal on mände?' }
		]);
	});
});

describe('ChatStore stand parcel', () => {
	it('remembers which parcel an answer listed the stands of', async () => {
		const geojson = { type: 'FeatureCollection' as const, features: [] };
		const { streamChat } = fakeStreamChat(
			[
				{ type: 'map', layer: 'parcel', cadastral_id: '21401:001:0123', geojson, highlight: null },
				{ type: 'map', layer: 'stands', cadastral_id: '21401:001:0123', geojson, highlight: null },
				{ type: 'text', delta: 'Eraldised.' }
			],
			[
				{ type: 'map', layer: 'parcel', cadastral_id: '10501:001:0003', geojson, highlight: null },
				{ type: 'text', delta: 'Katastriüksus.' }
			]
		);
		const chat = new ChatStore(streamChat);
		await chat.send('Millised eraldised on katastriüksusel 21401:001:0123?');
		await chat.send('Räägi katastriüksusest 10501:001:0003');

		expect(chat.messages[1].standsParcel).toBe('21401:001:0123');
		expect(chat.messages[3].standsParcel).toBeUndefined(); // no stands in this answer
	});
});

describe('ChatStore retry', () => {
	it('asks a failed question again: one question, a fresh answer', async () => {
		const { requests, streamChat } = fakeStreamChat(
			[{ type: 'error', message: 'Keelemudeli teenus andis vea. Proovi uuesti.' }],
			[{ type: 'text', delta: 'Vastus.' }, { type: 'done' }]
		);
		const chat = new ChatStore(streamChat);
		await chat.send('Mis on boniteet?');
		expect(chat.canRetry).toBe(true);

		await chat.retry();
		expect(chat.messages.map((m) => [m.role, m.content, m.error])).toEqual([
			['user', 'Mis on boniteet?', undefined],
			['assistant', 'Vastus.', undefined]
		]);
		expect(requests[1]).toEqual([{ role: 'user', content: 'Mis on boniteet?' }]);
		expect(chat.canRetry).toBe(false);
	});

	it('also retries a failed request (backend down or a non-2xx answer)', async () => {
		const { streamChat } = fakeStreamChat(
			[new ChatRequestError('Server vastas veaga (502). Proovi uuesti.')],
			[{ type: 'text', delta: 'Vastus.' }]
		);
		const chat = new ChatStore(streamChat);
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
		const chat = new ChatStore(streamChat);
		await chat.send('Esimene');
		await chat.send('Teine');
		await chat.retry();

		expect(chat.messages.map((m) => m.content)).toEqual([
			'Esimene',
			'Esimene vastus.',
			'Teine',
			'Teine vastus.'
		]);
		expect(requests[2]).toEqual([
			{ role: 'user', content: 'Esimene' },
			{ role: 'assistant', content: 'Esimene vastus.' },
			{ role: 'user', content: 'Teine' }
		]);
	});

	it('does not retry a stopped answer or a good one', async () => {
		const stopped = new ChatStore(async function* (_messages, signal) {
			yield { type: 'text', delta: 'Poo' };
			await new Promise((resolve) => signal?.addEventListener('abort', resolve));
			throw new DOMException('Aborted', 'AbortError');
		});
		const sending = stopped.send('Küsimus');
		await new Promise((resolve) => setTimeout(resolve));
		stopped.stop();
		await sending;
		expect(stopped.messages[1].stopped).toBe(true);
		expect(stopped.canRetry).toBe(false);

		const { streamChat } = fakeStreamChat([{ type: 'text', delta: 'Vastus.' }]);
		const good = new ChatStore(streamChat);
		await good.send('Küsimus');
		expect(good.canRetry).toBe(false);
	});
});
