import { describe, expect, it } from 'vitest';
import { ApiError } from '../http';
import { fakeFetch, json } from '../testing';
import { createAuthApi } from './api';

const USER = { id: 'u1', email: 'oliver@example.ee' };

describe('auth api', () => {
	it('sends login as a JSON post and returns the user', async () => {
		const { requests, fetchFn } = fakeFetch(json(200, USER));
		const api = createAuthApi(fetchFn);

		expect(await api.login('oliver@example.ee', 'salasõna1')).toEqual(USER);
		expect(requests.map((r) => [r.method, r.url, r.body])).toEqual([
			['POST', '/api/auth/login', { email: 'oliver@example.ee', password: 'salasõna1' }]
		]);
		expect(requests[0].headers['content-type']).toBe('application/json');
	});

	it('me: the user, or null when logged out', async () => {
		const { requests, fetchFn } = fakeFetch(
			json(200, USER),
			json(401, { detail: 'Palun logi sisse.' })
		);
		const api = createAuthApi(fetchFn);

		expect(await api.me()).toEqual(USER);
		expect(await api.me()).toBeNull();
		expect(requests.map((r) => [r.method, r.url])).toEqual([
			['GET', '/api/auth/me'],
			['GET', '/api/auth/me']
		]);
	});

	it('logout posts without a body and accepts 204', async () => {
		const { requests, fetchFn } = fakeFetch(json(204));
		await expect(createAuthApi(fetchFn).logout()).resolves.toBeUndefined();
		expect(requests[0]).toMatchObject({ method: 'POST', url: '/api/auth/logout', body: undefined });
	});

	it("carries the backend's Estonian detail and the status", async () => {
		const { fetchFn } = fakeFetch(json(401, { detail: 'Vale e-post või parool.' }));
		const api = createAuthApi(fetchFn);

		const wrong = await api.login('a@b.ee', 'vale').catch((e) => e);
		expect(wrong).toBeInstanceOf(ApiError);
		expect(wrong).toMatchObject({ message: 'Vale e-post või parool.', status: 401 });
	});

	it('falls back to a generic message without a usable detail', async () => {
		const { fetchFn } = fakeFetch(
			json(422, { detail: [{ loc: ['body', 'email'], msg: 'field required' }] }),
			new Response('Bad Gateway', { status: 502 }),
			new TypeError('Failed to fetch')
		);
		const api = createAuthApi(fetchFn);

		await expect(api.login('', '')).rejects.toThrow('Server vastas veaga (422). Proovi uuesti.');
		await expect(api.me()).rejects.toMatchObject({ status: 502 });
		await expect(api.me()).rejects.toMatchObject({
			message: 'Serveriga ei saanud ühendust. Kas taustateenus töötab?',
			status: null
		});
	});
});
