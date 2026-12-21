import { ApiError } from '../http';
import { createAuthApi, type AuthApi, type User } from './api';

/**
 * `unknown`: `init()` hasn't answered yet. `ready`: we know whether someone is logged in.
 * `unavailable`: the backend or its database is down (503 or no connection), so accounts
 * and history can't be used, but the anonymous chat still works.
 */
export type AuthStatus = 'unknown' | 'ready' | 'unavailable';

/** Who is logged in. One instance for the app, created in the root layout. */
export class AuthStore {
	user = $state<User | null>(null);
	status = $state<AuthStatus>('unknown');

	readonly #api: AuthApi;
	readonly #locked: () => boolean;
	#init: Promise<void> | null = null;

	/** `locked`: true while a track records (spec 15 §7.4): logout does nothing then. */
	constructor(
		api: AuthApi = createAuthApi(),
		{ locked = () => false }: { locked?: () => boolean } = {}
	) {
		this.#api = api;
		this.#locked = locked;
	}

	/** Ask the backend once who is logged in. Calling it again returns the same promise. */
	init(): Promise<void> {
		this.#init ??= this.#loadUser();
		return this.#init;
	}

	async #loadUser(): Promise<void> {
		try {
			this.user = await this.#api.me();
			this.status = 'ready';
		} catch {
			this.user = null;
			this.status = 'unavailable';
		}
	}

	/** Throws an `ApiError` with the Estonian message to show under the form. */
	async login(email: string, password: string): Promise<void> {
		this.#loggedIn(await this.#api.login(email, password));
	}

	async register(email: string, password: string): Promise<void> {
		this.#loggedIn(await this.#api.register(email, password));
	}

	/**
	 * Logged out locally even if the request fails: the cookie is the server's problem.
	 * Nothing while locked.
	 */
	async logout(): Promise<void> {
		if (this.#locked()) return;
		try {
			await this.#api.logout();
		} catch (error) {
			if (!(error instanceof ApiError)) throw error;
		} finally {
			this.user = null;
		}
	}

	#loggedIn(user: User): void {
		this.user = user;
		this.status = 'ready';
	}
}
