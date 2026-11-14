import { describe, expect, it } from 'vitest';
import { addSource, ChatStore, formatSources, type StreamChat } from './store.svelte';
import type { ChatEvent, ChatMessage } from './types';

const CADASTRE = 'Maa- ja Ruumiamet, katastriregister';
const FOREST = 'Keskkonnaagentuur, metsaregister';

/** A fake `streamChat` that answers each request with the next script; records the history. */
function fakeStreamChat(...scripts: ChatEvent[][]) {
	const requests: ChatMessage[][] = [];
	const streamChat: StreamChat = async function* (messages) {
		requests.push(messages);
		yield* scripts.shift() ?? [];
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
