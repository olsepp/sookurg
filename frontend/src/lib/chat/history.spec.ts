import { describe, expect, it } from 'vitest';
import {
	MAX_HISTORY_MESSAGES,
	MAX_INPUT_CHARS,
	mapNoteContext,
	toHistory,
	type HistoryEntry
} from './history';
import type { MapEvent, MapLayer } from './types';

/** A map event of `layer` in `scope`, its outlines carrying `units`. */
function scoped(layer: MapLayer, scope: string, units: string[] = []): MapEvent {
	return {
		type: 'map',
		layer,
		scope,
		cadastral_id: scope.startsWith('ky:') ? scope.slice(3) : null,
		geojson: {
			type: 'FeatureCollection',
			features: units.map((id) => ({
				type: 'Feature',
				geometry: null,
				properties: { cadastral_id: id }
			}))
		},
		highlight: null,
		outline: null
	};
}

const UNIT_NOTE = [scoped('parcel', 'ky:21401:001:0123', ['21401:001:0123'])];
const PROPERTY_NOTE = [
	scoped('parcel', 'kinnistu:641740', ['20301:002:0963', '20301:002:0961', '20301:002:0962']),
	scoped('property', 'kinnistu:641740')
];
const UNIT_CONTEXT = '(Kasutaja avas kaardil katastriüksuse 21401:001:0123.)';
const PROPERTY_CONTEXT =
	'(Kasutaja avas kaardil kinnistu 641740, katastriüksused 20301:002:0961, 20301:002:0962, ' +
	'20301:002:0963.)';

const user = (content: string): HistoryEntry => ({ role: 'user', content });
const answer = (content: string): HistoryEntry => ({ role: 'assistant', content });
const note = (mapEvents: MapEvent[], content = 'Kaardil: …'): HistoryEntry => ({
	role: 'map',
	content,
	mapEvents
});

function pairs(history: { role: string; content: string }[]) {
	return history.map(({ role, content }) => [role, content]);
}

describe('toHistory', () => {
	it('appends the new message', () => {
		expect(pairs(toHistory([user('Tere'), answer('Tere!')], 'Kuidas läheb?'))).toEqual([
			['user', 'Tere'],
			['assistant', 'Tere!'],
			['user', 'Kuidas läheb?']
		]);
	});

	it('skips a pair whose answer is empty', () => {
		const messages = [user('Esimene'), answer(''), user('Teine'), answer('Osaline vastus')];
		expect(pairs(toHistory(messages, 'Kolmas'))).toEqual([
			['user', 'Teine'],
			['assistant', 'Osaline vastus'],
			['user', 'Kolmas']
		]);
	});

	it('keeps the newest messages, an odd number, starting with the user', () => {
		const messages = Array.from({ length: 30 }, (_, i) => [user(`K${i}`), answer(`V${i}`)]).flat();
		const history = toHistory(messages, 'Uus');
		expect(history).toHaveLength(MAX_HISTORY_MESSAGES);
		expect(history[0]).toEqual({ role: 'user', content: 'K11' });
		expect(history.at(-1)).toEqual({ role: 'user', content: 'Uus' });
	});

	it('keeps the pairs right with notes between them', () => {
		const messages = [
			note(UNIT_NOTE, 'Kaardil: A'),
			user('Esimene'),
			answer('Vastus 1'),
			note(UNIT_NOTE, 'Kaardil: B'),
			note(UNIT_NOTE, 'Kaardil: C'),
			user('Teine'),
			answer('Vastus 2')
		];
		expect(pairs(toHistory(messages, 'Kolmas'))).toEqual([
			['user', 'Esimene'],
			['assistant', 'Vastus 1'],
			['user', 'Teine'],
			['assistant', 'Vastus 2'],
			// Both notes are older than the last answer.
			['user', 'Kolmas']
		]);
	});

	it('puts the newest note in front of the new message', () => {
		const messages = [user('Esimene'), answer('Vastus'), note(UNIT_NOTE), note(PROPERTY_NOTE)];
		expect(pairs(toHistory(messages, 'Mis puuliigid siin kasvavad?'))).toEqual([
			['user', 'Esimene'],
			['assistant', 'Vastus'],
			['user', `${PROPERTY_CONTEXT}\nMis puuliigid siin kasvavad?`]
		]);
	});

	it('takes a note at the very start', () => {
		expect(pairs(toHistory([note(UNIT_NOTE)], 'Mis siin kasvab?'))).toEqual([
			['user', `${UNIT_CONTEXT}\nMis siin kasvab?`]
		]);
	});

	it('still counts a note before a failed answer (the model never saw it)', () => {
		const failed: HistoryEntry = { role: 'assistant', content: '' };
		const messages = [note(UNIT_NOTE), user('Mis siin kasvab?'), failed];
		expect(pairs(toHistory(messages, 'Mis siin kasvab?'))).toEqual([
			['user', `${UNIT_CONTEXT}\nMis siin kasvab?`]
		]);
	});

	it('says nothing for a note without events (a reopened saved chat)', () => {
		const messages: HistoryEntry[] = [{ role: 'map', content: 'Kaardil: …' }];
		expect(pairs(toHistory(messages, 'Mis siin kasvab?'))).toEqual([['user', 'Mis siin kasvab?']]);
	});

	it('leaves the line out when the message would grow past the limit', () => {
		const longest = 'x'.repeat(MAX_INPUT_CHARS);
		expect(toHistory([note(UNIT_NOTE)], longest).at(-1)?.content).toBe(longest);
		const fits = 'x'.repeat(MAX_INPUT_CHARS - UNIT_CONTEXT.length - 1);
		const sent = toHistory([note(UNIT_NOTE)], fits).at(-1)?.content;
		expect(sent).toBe(`${UNIT_CONTEXT}\n${fits}`);
		expect(sent).toHaveLength(MAX_INPUT_CHARS);
		const tooLong = `${fits}x`;
		expect(toHistory([note(UNIT_NOTE)], tooLong).at(-1)?.content).toBe(tooLong);
	});
});

describe('mapNoteContext', () => {
	it("names a unit's opening", () => {
		expect(mapNoteContext(UNIT_NOTE)).toBe(UNIT_CONTEXT);
	});

	it('names a property with its one unit or its units, sorted', () => {
		const one = [scoped('parcel', 'kinnistu:5765750', ['21401:001:0123'])];
		expect(mapNoteContext(one)).toBe(
			'(Kasutaja avas kaardil kinnistu 5765750, katastriüksus 21401:001:0123.)'
		);
		expect(mapNoteContext(PROPERTY_NOTE)).toBe(PROPERTY_CONTEXT);
	});

	it('names at most 10 units of a big property', () => {
		const many = Array.from({ length: 12 }, (_, i) => `10000:001:${String(i).padStart(4, '0')}`);
		const text = mapNoteContext([scoped('parcel', 'kinnistu:1', many.reverse())]);
		expect(text).toBe(
			`(Kasutaja avas kaardil kinnistu 1, katastriüksused ${many
				.slice()
				.sort()
				.slice(0, 10)
				.join(', ')} ja veel 2.)`
		);
	});

	it('says nothing without a parcel event', () => {
		expect(mapNoteContext([])).toBeNull();
		expect(mapNoteContext([scoped('matches', 'otsing:kase|')])).toBeNull();
	});
});
