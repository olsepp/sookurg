import { describe, expect, it } from 'vitest';
import { SseParser } from './sse';

function parseAll(chunks: string[]) {
	const parser = new SseParser();
	return chunks.flatMap((chunk) => parser.push(chunk));
}

describe('SseParser', () => {
	it('parses one complete event', () => {
		expect(parseAll(['event: text\ndata: {"delta": "Tere"}\n\n'])).toEqual([
			{ event: 'text', data: '{"delta": "Tere"}' }
		]);
	});

	it('parses several events in one chunk', () => {
		expect(parseAll(['event: text\ndata: a\n\nevent: done\ndata: {}\n\n'])).toEqual([
			{ event: 'text', data: 'a' },
			{ event: 'done', data: '{}' }
		]);
	});

	it('handles an event split across chunks at any point', () => {
		const stream = 'event: text\ndata: {"delta": "mets"}\n\nevent: done\ndata: {}\n\n';
		const expected = [
			{ event: 'text', data: '{"delta": "mets"}' },
			{ event: 'done', data: '{}' }
		];
		for (let i = 1; i < stream.length; i++) {
			expect(parseAll([stream.slice(0, i), stream.slice(i)])).toEqual(expected);
		}
		expect(parseAll([...stream])).toEqual(expected); // one character per chunk
	});

	it('handles CRLF line endings, also when split between \\r and \\n', () => {
		const stream = 'event: text\r\ndata: x\r\n\r\n';
		expect(parseAll([stream])).toEqual([{ event: 'text', data: 'x' }]);
		expect(parseAll([...stream])).toEqual([{ event: 'text', data: 'x' }]);
	});

	it('joins multi-line data and ignores comments', () => {
		expect(parseAll([': keep-alive\ndata: one\ndata: two\n\n'])).toEqual([
			{ event: 'message', data: 'one\ntwo' }
		]);
	});

	it('keeps unknown event types for the caller to ignore', () => {
		expect(parseAll(['event: map\ndata: {}\n\n'])).toEqual([{ event: 'map', data: '{}' }]);
	});

	it('does not emit an event before its blank line arrives', () => {
		expect(parseAll(['event: text\ndata: x\n'])).toEqual([]);
	});
});
