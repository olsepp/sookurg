import { describe, expect, it } from 'vitest';
import { ApiError } from '../http';
import { fakeFetch as recordingFetch, json } from '../testing';
import {
	fetchComposition,
	fetchNotifications,
	fetchOpenMap,
	fetchUnitsNear,
	fetchPropertyNotifications,
	fetchPropertyProtection,
	fetchPropertyStands,
	fetchProtection,
	fetchStands,
	StandRequestError
} from './api';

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

describe('fetchPropertyStands', () => {
	it("gets the stands of a unit's whole property from the backend", async () => {
		const { fetchFn, urls } = fakeFetch({ cadastral_id: '28401:001:0640', geojson: stands });
		expect(await fetchPropertyStands('28401:001:0640', undefined, fetchFn)).toEqual(stands);
		expect(urls).toEqual(['/api/map/property-stands/28401%3A001%3A0640']);
	});

	it('throws on an error response', async () => {
		const { fetchFn } = fakeFetch({ detail: 'Kinnistul on liiga palju katastriüksusi.' }, 409);
		await expect(fetchPropertyStands('28401:001:0640', undefined, fetchFn)).rejects.toThrow('409');
	});
});

describe('fetchProtection and fetchPropertyProtection', () => {
	const protection = {
		type: 'FeatureCollection',
		features: [
			{
				type: 'Feature',
				geometry: null,
				properties: {
					kind: 'protected_area',
					label: 'kaitsealune park',
					name: 'Taagepera mõisa park',
					relation: 'overlaps',
					distance_m: 0,
					overlap_pct: 7.1
				}
			}
		]
	};
	const answer = { cadastral_id: '20301:002:0961', geojson: protection };

	it("gets a unit's protection from the backend", async () => {
		const { fetchFn, urls } = fakeFetch(answer);
		expect(await fetchProtection('20301:002:0961', undefined, fetchFn)).toEqual(protection);
		expect(urls).toEqual(['/api/map/protection/20301%3A002%3A0961']);
	});

	it("gets the protection of a unit's whole property from the backend", async () => {
		const { fetchFn, urls } = fakeFetch(answer);
		expect(await fetchPropertyProtection('20301:002:0961', undefined, fetchFn)).toEqual(protection);
		expect(urls).toEqual(['/api/map/property-protection/20301%3A002%3A0961']);
	});

	it('throws on an error response or an answer without a FeatureCollection', async () => {
		const down = fakeFetch({ detail: 'Looduskaitse andmete teenus ei vastanud.' }, 503);
		await expect(fetchProtection('20301:002:0961', undefined, down.fetchFn)).rejects.toThrow('503');
		const tooMany = fakeFetch({ detail: 'Kinnistul on liiga palju katastriüksusi.' }, 409);
		await expect(
			fetchPropertyProtection('20301:002:0961', undefined, tooMany.fetchFn)
		).rejects.toThrow('409');
		const odd = fakeFetch({ cadastral_id: '20301:002:0961' });
		await expect(fetchProtection('20301:002:0961', undefined, odd.fetchFn)).rejects.toThrow(
			'FeatureCollection'
		);
	});
});

describe('fetchNotifications and fetchPropertyNotifications', () => {
	const notifications = {
		type: 'FeatureCollection',
		features: [
			{
				type: 'Feature',
				geometry: null,
				properties: {
					number: '50001248681',
					cadastral_id: '86301:004:0446',
					stand: '7',
					work_type: 'lageraie',
					work_code: 'LR',
					group: 'clear_cut',
					area_ha: 0.58,
					volume_m3: null,
					decided: '2026-10-13',
					valid_until: '2028-10-12'
				}
			}
		]
	};
	const answer = { cadastral_id: '86301:004:0446', geojson: notifications };

	it("gets a unit's notifications from the backend", async () => {
		const { fetchFn, urls } = fakeFetch(answer);
		expect(await fetchNotifications('86301:004:0446', undefined, fetchFn)).toEqual(notifications);
		expect(urls).toEqual(['/api/map/notifications/86301%3A004%3A0446']);
	});

	it("gets the notifications of a unit's whole property from the backend", async () => {
		const { fetchFn, urls } = fakeFetch(answer);
		expect(await fetchPropertyNotifications('86301:004:0445', undefined, fetchFn)).toEqual(
			notifications
		);
		expect(urls).toEqual(['/api/map/property-notifications/86301%3A004%3A0445']);
	});

	it('throws on an error response or an answer without a FeatureCollection', async () => {
		const down = fakeFetch({ detail: 'Metsaregistri teenus ei vastanud.' }, 503);
		await expect(fetchNotifications('86301:004:0446', undefined, down.fetchFn)).rejects.toThrow(
			'503'
		);
		const tooMany = fakeFetch({ detail: 'Kinnistul on liiga palju katastriüksusi.' }, 409);
		await expect(
			fetchPropertyNotifications('86301:004:0446', undefined, tooMany.fetchFn)
		).rejects.toThrow('409');
		const odd = fakeFetch({ cadastral_id: '86301:004:0446' });
		await expect(fetchNotifications('86301:004:0446', undefined, odd.fetchFn)).rejects.toThrow(
			'FeatureCollection'
		);
	});
});

describe('fetchComposition', () => {
	const composition = {
		cadastral_id: '21401:001:0123',
		stand: 'SJ286-14',
		area_ha: 1.1,
		mean_age: 98,
		inventory_date: '2012-01-01',
		storeys: [{ storey: 'esimene', composition: '10MA', species: [] }]
	};

	it("gets one stand's composition from the backend", async () => {
		const { fetchFn, urls } = fakeFetch(composition);
		expect(await fetchComposition('21401:001:0123', 'SJ286-14', undefined, fetchFn)).toEqual(
			composition
		);
		expect(urls).toEqual(['/api/map/stands/21401%3A001%3A0123/SJ286-14']);
	});

	it("throws the backend's message on an error response", async () => {
		const { fetchFn } = fakeFetch({ detail: 'Registris on selle nimega mitu eraldist.' }, 409);
		const request = fetchComposition('30101:001:0044', '13', undefined, fetchFn);
		await expect(request).rejects.toBeInstanceOf(StandRequestError);
		await expect(request).rejects.toThrow('Registris on selle nimega mitu eraldist.');
	});

	it('throws a general message when there is no usable answer', async () => {
		const { fetchFn } = fakeFetch({ stand: 'SJ286-14' }); // no storeys
		await expect(
			fetchComposition('21401:001:0123', 'SJ286-14', undefined, fetchFn)
		).rejects.toThrow('Koosseisu ei õnnestunud laadida.');
		const failing: typeof fetch = async () => {
			throw new TypeError('Failed to fetch');
		};
		await expect(
			fetchComposition('21401:001:0123', 'SJ286-14', undefined, failing)
		).rejects.toThrow('Koosseisu ei õnnestunud laadida.');
	});
});

describe('fetchUnitsNear', () => {
	const unit = {
		cadastral_id: '21401:001:0123',
		address: 'Surju metskond 4',
		place: 'Surju, Saarde vald',
		property_id: '5765750',
		area_ha: 12.3,
		inside: true,
		distance_m: 0
	};

	it('asks with the position at 6 decimals and reads the answer', async () => {
		const answer = { units: [unit], fetched_at: '2026-12-21T10:00:00Z' };
		const { requests, fetchFn } = recordingFetch(json(200, answer));
		const signal = new AbortController().signal;
		expect(await fetchUnitsNear([24.7536123456, 58.3501], signal, fetchFn)).toEqual(answer);
		expect(requests[0].url).toBe('/api/map/units-near?lon=24.753612&lat=58.350100');
		expect(requests[0].signal).toBe(signal);
	});

	it("throws an ApiError with the backend's detail", async () => {
		const { fetchFn } = recordingFetch(json(422, { detail: 'Asukoht ei ole Eestis.' }));
		const error = await fetchUnitsNear([10, 50], undefined, fetchFn).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(ApiError);
		expect(error).toMatchObject({ message: 'Asukoht ei ole Eestis.', status: 422 });
	});
});

describe('fetchOpenMap', () => {
	const answer = {
		events: [{ layer: 'parcel', scope: 'ky:21401:001:0123' }],
		title: 'Kaardil: katastriüksus 21401:001:0123 (Surju metskond 4)',
		citations: [{ source: 'Maa- ja Ruumiamet, katastriregister', detail: null }]
	};

	it('gets a unit or a property, the number escaped', async () => {
		const { requests, fetchFn } = recordingFetch(json(200, answer), json(200, answer));
		expect(await fetchOpenMap('unit', '21401:001:0123', fetchFn)).toEqual(answer);
		await fetchOpenMap('property', '21401:001:0123', fetchFn);
		expect(requests.map((r) => [r.method, r.url])).toEqual([
			['GET', '/api/map/open/unit/21401%3A001%3A0123'],
			['GET', '/api/map/open/property/21401%3A001%3A0123']
		]);
	});

	it("throws an ApiError with the backend's detail", async () => {
		const { fetchFn } = recordingFetch(json(404, { detail: 'Katastriüksust ei leitud.' }));
		const error = await fetchOpenMap('unit', '21401:001:9999', fetchFn).catch((e: unknown) => e);
		expect(error).toMatchObject({ message: 'Katastriüksust ei leitud.', status: 404 });
	});
});
