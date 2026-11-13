import { describe, expect, it } from 'vitest';
import { fetchStands } from './api';

const stands = {
	type: 'FeatureCollection',
	features: [{ type: 'Feature', geometry: null, properties: { stand: 'SJ286-14' } }]
};

function fakeFetch(body: unknown, status = 200) {
	const urls: string[] = [];
	const fetchFn: typeof fetch = async (input) => {
		urls.push(String(input));
		return new Response(JSON.stringify(body), { status });
	};
	return { fetchFn, urls };
}

describe('fetchStands', () => {
	it('gets the stands of a parcel from the backend', async () => {
		const { fetchFn, urls } = fakeFetch({ cadastral_id: '21401:001:0123', geojson: stands });
		expect(await fetchStands('21401:001:0123', undefined, fetchFn)).toEqual(stands);
		expect(urls).toEqual(['/api/map/stands/21401%3A001%3A0123']);
	});

	it('throws on an error response', async () => {
		const { fetchFn } = fakeFetch({ detail: 'Metsaregistri teenus ei vastanud.' }, 503);
		await expect(fetchStands('21401:001:0123', undefined, fetchFn)).rejects.toThrow('503');
	});

	it('throws when the answer has no FeatureCollection', async () => {
		const { fetchFn } = fakeFetch({ cadastral_id: '21401:001:0123' });
		await expect(fetchStands('21401:001:0123', undefined, fetchFn)).rejects.toThrow(
			'FeatureCollection'
		);
	});
});
