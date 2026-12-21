import { describe, expect, it } from 'vitest';
import { fakeFetch, json } from '../testing';
import { createAuthApi } from './api';
import { AuthStore } from './store.svelte';

const USER = { id: 'u1', email: 'oliver@example.ee' };

function store(...responses: Parameters<typeof fakeFetch>) {
	const { requests, fetchFn } = fakeFetch(...responses);
	return { requests, auth: new AuthStore(createAuthApi(fetchFn)) };
}

describe('AuthStore.init', () => {
	it('200: logged in', async () => {
		const { auth } = store(json(200, USER));
		expect(auth.status).toBe('unknown');
		await auth.init();
		expect(auth.user).toEqual(USER);
		expect(auth.status).toBe('ready');
	});

	it('401: logged out, but ready', async () => {
		const { auth } = store(json(401, { detail: 'Palun logi sisse.' }));
		await auth.init();
		expect(auth.user).toBeNull();
		expect(auth.status).toBe('ready');
	});

	it('503: unavailable', async () => {
		const { auth } = store(json(503, { detail: 'Andmebaas pole kättesaadav.' }));
		await auth.init();
		expect(auth.user).toBeNull();
		expect(auth.status).toBe('unavailable');
	});

	it('a network error: unavailable', async () => {
		const { auth } = store(new TypeError('Failed to fetch'));
		await auth.init();
		expect(auth.status).toBe('unavailable');
	});

	it('asks only once', async () => {
		const { requests, auth } = store(json(200, USER));
		await Promise.all([auth.init(), auth.init()]);
		await auth.init();
		expect(requests).toHaveLength(1);
	});
});

describe('AuthStore login, register and logout', () => {
	it('sets the user on login and register', async () => {
		const { auth } = store(json(200, USER), json(204), json(201, USER));
		await auth.login('oliver@example.ee', 'salasõna1');
		expect(auth.user).toEqual(USER);
		expect(auth.status).toBe('ready');

		await auth.logout();
		expect(auth.user).toBeNull();

		await auth.register('oliver@example.ee', 'salasõna1');
		expect(auth.user).toEqual(USER);
	});

	it('a failed login throws the message and stays logged out', async () => {
		const { auth } = store(json(401, { detail: 'Vale e-post või parool.' }));
		await expect(auth.login('a@b.ee', 'vale')).rejects.toThrow('Vale e-post või parool.');
		expect(auth.user).toBeNull();
	});

	it('is logged out locally even when the logout request fails', async () => {
		const { auth } = store(json(200, USER), new TypeError('Failed to fetch'));
		await auth.login('oliver@example.ee', 'salasõna1');
		await auth.logout();
		expect(auth.user).toBeNull();
	});
});

describe('AuthStore while locked (spec 15 §7.4)', () => {
	it('logout does nothing while a track records', async () => {
		const { requests, fetchFn } = fakeFetch(json(200, USER), json(204, null));
		let locked = true;
		const auth = new AuthStore(createAuthApi(fetchFn), { locked: () => locked });
		await auth.init();
		await auth.logout();
		expect(auth.user).toEqual(USER);
		expect(requests).toHaveLength(1);

		locked = false;
		await auth.logout();
		expect(auth.user).toBeNull();
	});
});
