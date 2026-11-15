/** Test helpers (not imported by app code). */

export interface RecordedRequest {
	url: string;
	method: string;
	headers: Record<string, string>;
	/** The parsed JSON body, or undefined if there was none. */
	body: unknown;
	signal: AbortSignal | null;
}

/** A JSON response, or `null` for an empty one (e.g. 204). */
export function json(status: number, body: unknown = null): Response {
	if (body === null) return new Response(null, { status });
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' }
	});
}

/**
 * A fake `fetch` that records each request and answers it with the next response (a function
 * gets the request; an Error is thrown, like a network failure).
 */
export function fakeFetch(
	...responses: (Response | Error | ((request: RecordedRequest) => Response | Promise<Response>))[]
) {
	const requests: RecordedRequest[] = [];
	const fetchFn: typeof fetch = async (input, init = {}) => {
		const request: RecordedRequest = {
			url: String(input),
			method: init.method ?? 'GET',
			headers: Object.fromEntries(new Headers(init.headers).entries()),
			body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
			signal: init.signal ?? null
		};
		requests.push(request);
		const next = responses.shift();
		if (next === undefined) throw new Error(`unexpected request: ${request.method} ${request.url}`);
		if (next instanceof Error) throw next;
		return typeof next === 'function' ? next(request) : next;
	};
	return { requests, fetchFn };
}
