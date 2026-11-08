import type { SseEvent } from './types';

/**
 * Incremental Server-Sent Events parser.
 *
 * Feed it decoded text chunks as they arrive; it returns the events that are complete so far
 * and keeps any partial event buffered until the next chunk. Handles `\n`, `\r\n` and `\r`
 * line endings, multi-line `data:`, comments (`:`) and events split across chunks.
 * See https://html.spec.whatwg.org/multipage/server-sent-events.html#event-stream-interpretation
 */
export class SseParser {
	private buffer = '';
	private eventName = '';
	private dataLines: string[] = [];
	private lastChunkEndedWithCR = false;

	push(chunk: string): SseEvent[] {
		// A "\r\n" split across two chunks: the "\r" already ended the line, so skip the "\n".
		if (this.lastChunkEndedWithCR && chunk.startsWith('\n')) chunk = chunk.slice(1);
		this.lastChunkEndedWithCR = chunk.endsWith('\r');

		this.buffer += chunk;
		const events: SseEvent[] = [];

		// Process every complete line; the last piece is an unfinished line (or '').
		const lines = this.buffer.split(/\r\n|\r|\n/);
		this.buffer = lines.pop() ?? '';

		for (const line of lines) {
			const event = this.processLine(line);
			if (event) events.push(event);
		}
		return events;
	}

	private processLine(line: string): SseEvent | null {
		if (line === '') return this.dispatch();
		if (line.startsWith(':')) return null; // comment

		const colon = line.indexOf(':');
		const field = colon === -1 ? line : line.slice(0, colon);
		let value = colon === -1 ? '' : line.slice(colon + 1);
		if (value.startsWith(' ')) value = value.slice(1);

		if (field === 'event') this.eventName = value;
		else if (field === 'data') this.dataLines.push(value);
		// `id` and `retry` are not used by this app.
		return null;
	}

	private dispatch(): SseEvent | null {
		if (this.dataLines.length === 0) {
			this.eventName = '';
			return null;
		}
		const event = { event: this.eventName || 'message', data: this.dataLines.join('\n') };
		this.eventName = '';
		this.dataLines = [];
		return event;
	}
}
