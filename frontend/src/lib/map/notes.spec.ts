import { describe, expect, it } from 'vitest';
import { MAX_NOTE_CHARS, noteDate, noteText } from './notes';

describe('noteText', () => {
	it('trims the ends and keeps the line breaks inside', () => {
		expect(noteText('  tormimurd, ~20 puud\nkevadel koristada \n')).toBe(
			'tormimurd, ~20 puud\nkevadel koristada'
		);
		expect(noteText('a\n\n b')).toBe('a\n\n b');
	});

	it('is null for a blank text', () => {
		expect(noteText('')).toBeNull();
		expect(noteText(' \n\t \n')).toBeNull();
	});

	it('takes up to MAX_NOTE_CHARS characters after trimming', () => {
		expect(noteText('x'.repeat(MAX_NOTE_CHARS))).toBe('x'.repeat(MAX_NOTE_CHARS));
		expect(noteText(` ${'x'.repeat(MAX_NOTE_CHARS)} `)).toBe('x'.repeat(MAX_NOTE_CHARS));
		expect(noteText('x'.repeat(MAX_NOTE_CHARS + 1))).toBeNull();
	});
});

describe('noteDate', () => {
	// Noon UTC: the same day in every time zone the tests may run in.
	it('gives the day it was written', () => {
		expect(noteDate({ created: '2026-11-24T12:00:00.000Z', edited: null })).toBe('24.11.2026');
		expect(noteDate({ created: '2026-01-05T12:00:00Z', edited: null })).toBe('05.01.2026');
	});

	it('adds the day its text changed', () => {
		const note = { created: '2026-11-24T12:00:00.000Z', edited: '2026-11-25T12:00:00.000Z' };
		expect(noteDate(note)).toBe('24.11.2026 · muudetud 25.11.2026');
	});

	it("reads the backend's form of a date", () => {
		const note = { created: '2026-11-24T12:00:00.512000Z', edited: '2026-11-25T12:00:00+00:00' };
		expect(noteDate(note)).toBe('24.11.2026 · muudetud 25.11.2026');
	});
});
