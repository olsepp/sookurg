import { describe, expect, it } from 'vitest';
import { ApiError } from '../http';
import { fakeFetch, json } from '../testing';
import { createHistoryApi } from './api';

const SUMMARY = {
	id: '3f0c2b9e-0000-4000-8000-000000000001',
	title: 'Räägi katastriüksusest 21401:001:0123',
	created_at: '2026-11-15T10:00:00+00:00',
	updated_at: '2026-11-15T10:05:00+00:00'
};

describe('history api', () => {
	it('lists, with the trimmed query when there is one', async () => {
		const { requests, fetchFn } = fakeFetch(json(200, [SUMMARY]), json(200, []), json(200, []));
		const api = createHistoryApi(fetchFn);
		const signal = new AbortController().signal;

		expect(await api.listConversations(undefined, signal)).toEqual([SUMMARY]);
		await api.listConversations('  boniteet & 50% ');
		await api.listConversations('   ');
		expect(requests.map((r) => r.url)).toEqual([
			'/api/conversations',
			'/api/conversations?q=boniteet+%26+50%25',
			'/api/conversations'
		]);
		expect(requests[0].signal).toBe(signal);
	});

	it('gets, renames, deletes and saves measurements with the right methods and paths', async () => {
		const detail = { ...SUMMARY, messages: [], map_events: [], measurements: null };
		const measurements = {
			version: 3 as const,
			scope: 'ky:21401:001:0123',
			lines: [
				{
					points: [
						[24.51, 58.06],
						[24.515, 58.063],
						[24.52, 58.07]
					] as [number, number][]
				}
			],
			areas: [],
			notes: [
				{
					point: [24.5132, 58.0641] as [number, number],
					text: 'tormimurd',
					created: '2026-11-24T09:12:03.512Z',
					edited: null
				}
			]
		};
		const { requests, fetchFn } = fakeFetch(
			json(200, detail),
			json(200, { ...SUMMARY, title: 'Uus nimi' }),
			json(204),
			json(204),
			json(204),
			json(204)
		);
		const api = createHistoryApi(fetchFn);
		const id = SUMMARY.id;

		expect(await api.getConversation(id)).toEqual(detail);
		expect((await api.renameConversation(id, 'Uus nimi')).title).toBe('Uus nimi');
		await api.deleteConversation(id);
		await api.deleteAllConversations();
		await api.deleteLastTurn(id);
		await api.saveMeasurements(id, measurements);

		expect(requests.map((r) => [r.method, r.url, r.body])).toEqual([
			['GET', `/api/conversations/${id}`, undefined],
			['PATCH', `/api/conversations/${id}`, { title: 'Uus nimi' }],
			['DELETE', `/api/conversations/${id}`, undefined],
			['DELETE', '/api/conversations', undefined],
			['DELETE', `/api/conversations/${id}/last-turn`, undefined],
			['PUT', `/api/conversations/${id}/measurements`, measurements]
		]);
	});

	it('escapes the ID in the path', async () => {
		const { requests, fetchFn } = fakeFetch(json(404, { detail: 'Vestlust ei leitud.' }));
		await expect(createHistoryApi(fetchFn).getConversation('a/../b')).rejects.toThrow();
		expect(requests[0].url).toBe('/api/conversations/a%2F..%2Fb');
	});

	it("throws the backend's detail with the status", async () => {
		const { fetchFn } = fakeFetch(
			json(404, { detail: 'Vestlust ei leitud.' }),
			json(409, { detail: 'Viimast vastust ei saa uuesti küsida.' }),
			json(422, { detail: 'Pealkiri peab olema 1–100 märki pikk.' })
		);
		const api = createHistoryApi(fetchFn);

		await expect(api.getConversation('x')).rejects.toMatchObject({
			message: 'Vestlust ei leitud.',
			status: 404
		});
		await expect(api.deleteLastTurn('x')).rejects.toThrow('Viimast vastust ei saa uuesti küsida.');
		await expect(api.renameConversation('x', ' ')).rejects.toThrow(
			'Pealkiri peab olema 1–100 märki pikk.'
		);
	});

	it('opens a unit or property on the map as a map note', async () => {
		const answer = {
			conversation: { id: SUMMARY.id, title: 'kinnistu 641740 (Kõnnu · 3 katastriüksust)' },
			title: 'Kaardil: kinnistu 641740 (Kõnnu · 3 katastriüksust)',
			events: [{ layer: 'parcel', scope: 'kinnistu:641740' }],
			citations: [{ source: 'Maa- ja Ruumiamet, katastriregister', detail: null }]
		};
		const { requests, fetchFn } = fakeFetch(json(200, answer), json(200, answer));
		const api = createHistoryApi(fetchFn);

		expect(await api.openMapInConversation(null, 'property', '21401:001:0123')).toEqual(answer);
		await api.openMapInConversation(SUMMARY.id, 'unit', '21401:001:0123');

		expect(requests.map((r) => [r.method, r.url, r.body])).toEqual([
			[
				'POST',
				'/api/conversations/open-map',
				{ conversation_id: null, kind: 'property', cadastral_id: '21401:001:0123' }
			],
			[
				'POST',
				'/api/conversations/open-map',
				{ conversation_id: SUMMARY.id, kind: 'unit', cadastral_id: '21401:001:0123' }
			]
		]);
	});

	it("throws an opening's error with the backend's detail", async () => {
		const { fetchFn } = fakeFetch(json(404, { detail: 'Katastriüksusel pole kinnistut.' }));
		const error = await createHistoryApi(fetchFn)
			.openMapInConversation(null, 'property', '21401:001:0123')
			.catch((e: unknown) => e);
		expect(error).toBeInstanceOf(ApiError);
		expect(error).toMatchObject({ message: 'Katastriüksusel pole kinnistut.', status: 404 });
	});
});
