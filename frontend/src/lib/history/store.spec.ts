import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../http';
import type { ConversationSummary, HistoryApi } from './api';
import { groupByDate } from './groups';
import { HistoryStore, SEARCH_DEBOUNCE_MS } from './store.svelte';

function summary(id: string, updated_at = '2026-11-15T10:00:00+02:00'): ConversationSummary {
	return { id, title: `Vestlus ${id}`, created_at: '2026-11-01T10:00:00+02:00', updated_at };
}

/** A fake API: every call resolves unless its handler is replaced; records list queries. */
function fakeApi(overrides: Partial<HistoryApi> = {}) {
	const queries: (string | undefined)[] = [];
	const api: HistoryApi = {
		listConversations: async (q) => {
			queries.push(q);
			return [];
		},
		getConversation: async () => {
			throw new Error('not used');
		},
		renameConversation: async (id, title) => ({ ...summary(id), title }),
		deleteConversation: async () => {},
		deleteAllConversations: async () => {},
		deleteLastTurn: async () => {},
		saveMeasurements: async () => {},
		openMapInConversation: async () => {
			throw new Error('not used');
		},
		...overrides
	};
	return { api, queries };
}

const failure = () => Promise.reject(new ApiError('Andmebaas pole kättesaadav.', 503));

describe('HistoryStore.refresh', () => {
	it('lists with the current query and sets the status', async () => {
		const items = [summary('a'), summary('b')];
		const { api, queries } = fakeApi({
			listConversations: async (q) => {
				queries.push(q);
				return items;
			}
		});
		const history = new HistoryStore(api);
		history.query = ' boniteet ';

		const refreshing = history.refresh();
		expect(history.status).toBe('loading');
		await refreshing;
		expect(history.status).toBe('idle');
		expect(history.items).toEqual(items);
		expect(history.listedQuery).toBe('boniteet');
		expect(queries).toEqual(['boniteet']);
	});

	it('an error sets the status and the message', async () => {
		const history = new HistoryStore(fakeApi({ listConversations: failure }).api);
		await history.refresh();
		expect(history.status).toBe('error');
		expect(history.error).toBe('Andmebaas pole kättesaadav.');
	});

	it('aborts the running request; its late answer is ignored', async () => {
		const signals: AbortSignal[] = [];
		const resolvers: ((items: ConversationSummary[]) => void)[] = [];
		const history = new HistoryStore(
			fakeApi({
				listConversations: (_q, signal) => {
					signals.push(signal!);
					return new Promise((resolve) => resolvers.push(resolve));
				}
			}).api
		);

		const first = history.refresh();
		const second = history.refresh();
		expect(signals[0].aborted).toBe(true);
		resolvers[1]([summary('new')]);
		resolvers[0]([summary('old')]);
		await Promise.all([first, second]);
		expect(history.items.map((i) => i.id)).toEqual(['new']);
	});
});

describe('HistoryStore.setQuery', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it('waits for the typing to pause, then lists once', async () => {
		vi.useFakeTimers();
		const { api, queries } = fakeApi();
		const history = new HistoryStore(api);

		history.setQuery('b');
		history.setQuery('bo');
		history.setQuery('bon');
		expect(history.query).toBe('bon');
		await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS - 1);
		expect(queries).toEqual([]);
		await vi.advanceTimersByTimeAsync(1);
		expect(queries).toEqual(['bon']);
	});
});

describe('HistoryStore.upsert', () => {
	it('puts the conversation first, replacing the old row and keeping created_at', () => {
		const history = new HistoryStore(fakeApi().api);
		history.items = [summary('a'), summary('b'), summary('c')];

		history.upsert({ id: 'b', title: 'Uus pealkiri', updated_at: '2026-11-15T12:00:00+02:00' });
		expect(history.items.map((i) => i.id)).toEqual(['b', 'a', 'c']);
		expect(history.items[0]).toEqual({
			id: 'b',
			title: 'Uus pealkiri',
			created_at: '2026-11-01T10:00:00+02:00',
			updated_at: '2026-11-15T12:00:00+02:00'
		});

		history.upsert({ id: 'd', title: 'Uus', updated_at: '2026-11-15T12:05:00+02:00' });
		expect(history.items.map((i) => i.id)).toEqual(['d', 'b', 'a', 'c']);
		expect(history.items[0].created_at).toBe('2026-11-15T12:05:00+02:00');
	});

	it('leaves a new conversation out of a search result', () => {
		const history = new HistoryStore(fakeApi().api);
		history.items = [summary('a')];
		history.listedQuery = 'boniteet';

		history.upsert({ id: 'new', title: 'Uus', updated_at: '2026-11-15T12:00:00+02:00' });
		history.upsert({ id: 'a', title: 'Vestlus a', updated_at: '2026-11-15T12:00:00+02:00' });
		expect(history.items.map((i) => i.id)).toEqual(['a']);
	});
});

describe('HistoryStore optimistic actions', () => {
	it('rename shows the new title at once and keeps the server answer', async () => {
		let finish: () => void = () => {};
		const history = new HistoryStore(
			fakeApi({
				renameConversation: (id, title) =>
					new Promise((resolve) => (finish = () => resolve({ ...summary(id), title })))
			}).api
		);
		history.items = [summary('a'), summary('b')];

		const renaming = history.rename('b', '  Minu   mets ');
		expect(history.items[1].title).toBe('Minu mets');
		finish();
		expect(await renaming).toBe(true);
		expect(history.items[1].title).toBe('Minu mets');
		expect(history.actionError).toBeNull();
	});

	it('rename rolls back on an error', async () => {
		const history = new HistoryStore(fakeApi({ renameConversation: failure }).api);
		history.items = [summary('a')];

		expect(await history.rename('a', 'Uus')).toBe(false);
		expect(history.items[0].title).toBe('Vestlus a');
		expect(history.actionError).toBe('Andmebaas pole kättesaadav.');
	});

	it('remove takes the row out at once and puts it back in its place on an error', async () => {
		let fail: () => void = () => {};
		const history = new HistoryStore(
			fakeApi({
				deleteConversation: () =>
					new Promise((_, reject) => (fail = () => reject(new ApiError('Viga.', 500))))
			}).api
		);
		history.items = [summary('a'), summary('b'), summary('c')];

		const removing = history.remove('b');
		expect(history.items.map((i) => i.id)).toEqual(['a', 'c']);
		fail();
		expect(await removing).toBe(false);
		expect(history.items.map((i) => i.id)).toEqual(['a', 'b', 'c']);
		expect(history.actionError).toBe('Viga.');
	});

	it('clear empties the list and restores it on an error', async () => {
		const history = new HistoryStore(fakeApi({ deleteAllConversations: failure }).api);
		history.items = [summary('a'), summary('b')];

		expect(await history.clear()).toBe(false);
		expect(history.items.map((i) => i.id)).toEqual(['a', 'b']);

		const ok = new HistoryStore(fakeApi().api);
		ok.items = [summary('a')];
		expect(await ok.clear()).toBe(true);
		expect(ok.items).toEqual([]);
	});

	it('reset forgets everything', async () => {
		const history = new HistoryStore(fakeApi({ renameConversation: failure }).api);
		history.items = [summary('a')];
		history.query = 'x';
		await history.rename('a', 'Uus');
		history.reset();
		expect([history.items, history.query, history.actionError, history.status]).toEqual([
			[],
			'',
			null,
			'idle'
		]);
	});
});

describe('groupByDate', () => {
	// Sunday 15 November 2026, 09:30 local time.
	const now = new Date(2026, 10, 15, 9, 30);
	const at = (day: number, hour = 12, minute = 0) =>
		summary(`${day}-${hour}:${minute}`, new Date(2026, 10, day, hour, minute).toISOString());

	it('splits at local midnight', () => {
		const items = [
			at(15, 0, 0), // today, the first minute
			at(14, 23, 59), // yesterday, the last minute
			at(14, 0, 0), // yesterday
			at(13, 23, 59), // two days ago
			at(8, 0, 0), // 7 days ago: the last day of the week
			at(7, 23, 59) // 8 days ago
		];
		expect(groupByDate(items, now).map((g) => [g.label, g.items.map((i) => i.id)])).toEqual([
			['Täna', ['15-0:0']],
			['Eile', ['14-23:59', '14-0:0']],
			['Viimased 7 päeva', ['13-23:59', '8-0:0']],
			['Varem', ['7-23:59']]
		]);
	});

	it('leaves out empty groups and counts the future as today', () => {
		const groups = groupByDate([at(16), at(1)], now);
		expect(groups.map((g) => g.label)).toEqual(['Täna', 'Varem']);
		expect(groupByDate([], now)).toEqual([]);
	});
});

describe('HistoryStore while locked (spec 15 §7.4)', () => {
	it('rename, delete and "Kustuta kõik" do nothing while a track records', async () => {
		const calls: string[] = [];
		const { api } = fakeApi({
			renameConversation: async (id, title) => {
				calls.push('rename');
				return { ...summary(id), title };
			},
			deleteConversation: async () => void calls.push('delete'),
			deleteAllConversations: async () => void calls.push('clear')
		});
		let locked = true;
		const history = new HistoryStore(api, { locked: () => locked });
		history.items = [summary('a'), summary('b')];

		expect(await history.rename('a', 'Uus nimi')).toBe(false);
		expect(await history.remove('a')).toBe(false);
		expect(await history.clear()).toBe(false);
		expect(calls).toEqual([]);
		expect(history.items).toEqual([summary('a'), summary('b')]);

		locked = false;
		expect(await history.remove('a')).toBe(true);
		expect(calls).toEqual(['delete']);
	});
});
