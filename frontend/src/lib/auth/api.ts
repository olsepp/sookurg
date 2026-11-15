import { ApiError, requestJson } from '../http';

/** The logged-in user, as the backend returns it. */
export interface User {
	id: string;
	email: string;
}

export interface AuthApi {
	/** The current user, or null when logged out (401). */
	me(): Promise<User | null>;
	login(email: string, password: string): Promise<User>;
	register(email: string, password: string): Promise<User>;
	logout(): Promise<void>;
}

/**
 * The `/api/auth` endpoints. The session lives in an HttpOnly cookie that the browser sends
 * by itself (same origin through the dev proxy). Errors are `ApiError`s with the backend's
 * Estonian `detail`.
 */
export function createAuthApi(fetchFn: typeof fetch = fetch): AuthApi {
	return {
		async me() {
			try {
				return await requestJson<User>(fetchFn, '/api/auth/me');
			} catch (error) {
				if (error instanceof ApiError && error.status === 401) return null;
				throw error;
			}
		},
		login(email, password) {
			return requestJson<User>(fetchFn, '/api/auth/login', {
				method: 'POST',
				body: { email, password }
			});
		},
		register(email, password) {
			return requestJson<User>(fetchFn, '/api/auth/register', {
				method: 'POST',
				body: { email, password }
			});
		},
		logout() {
			return requestJson<void>(fetchFn, '/api/auth/logout', { method: 'POST' });
		}
	};
}
