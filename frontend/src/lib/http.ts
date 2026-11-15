/** Shared request helpers for the JSON endpoints (auth, history) and the chat stream. */

/** An error whose message is safe to show to the user (Estonian). */
export class ApiError extends Error {
	/** The HTTP status, or null if the server could not be reached. */
	readonly status: number | null;

	constructor(message: string, status: number | null = null) {
		super(message);
		this.name = 'ApiError';
		this.status = status;
	}
}

export const MSG_UNREACHABLE = 'Serveriga ei saanud ühendust. Kas taustateenus töötab?';
export const MSG_UNEXPECTED = 'Tekkis ootamatu viga. Proovi uuesti.';

export function genericStatusMessage(status: number): string {
	return `Server vastas veaga (${status}). Proovi uuesti.`;
}

/** The message to show for anything a request threw. */
export function errorMessage(error: unknown): string {
	return error instanceof ApiError ? error.message : MSG_UNEXPECTED;
}

/**
 * `fetch`, but a network failure becomes an `ApiError` with status null (an abort is
 * rethrown as is). Non-2xx responses are returned; see `requestJson` for those.
 */
export async function send(
	fetchFn: typeof fetch,
	url: string,
	init: RequestInit = {}
): Promise<Response> {
	try {
		return await fetchFn(url, init);
	} catch (error) {
		if (init.signal?.aborted) throw error;
		throw new ApiError(MSG_UNREACHABLE);
	}
}

/**
 * A JSON request. A non-2xx response throws an `ApiError` carrying the backend's Estonian
 * `detail` (a string), or a generic message if there is none (e.g. FastAPI's own 422 list).
 * Returns the parsed body, or undefined for 204.
 */
export async function requestJson<T>(
	fetchFn: typeof fetch,
	url: string,
	{ method = 'GET', body, signal }: { method?: string; body?: unknown; signal?: AbortSignal } = {}
): Promise<T> {
	const headers: Record<string, string> = { Accept: 'application/json' };
	if (body !== undefined) headers['Content-Type'] = 'application/json';
	const response = await send(fetchFn, url, {
		method,
		headers,
		body: body === undefined ? undefined : JSON.stringify(body),
		signal
	});
	if (!response.ok) throw new ApiError(await errorDetail(response), response.status);
	if (response.status === 204) return undefined as T;
	try {
		return (await response.json()) as T;
	} catch {
		throw new ApiError(MSG_UNEXPECTED, response.status);
	}
}

async function errorDetail(response: Response): Promise<string> {
	try {
		const data: unknown = await response.json();
		if (typeof data === 'object' && data !== null) {
			const { detail } = data as Record<string, unknown>;
			if (typeof detail === 'string' && detail) return detail;
		}
	} catch {
		// Not JSON (e.g. the dev proxy's 502 page): use the generic text.
	}
	return genericStatusMessage(response.status);
}
