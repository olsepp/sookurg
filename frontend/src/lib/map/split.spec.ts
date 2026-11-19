import { describe, expect, it } from 'vitest';
import {
	clampWidth,
	defaultWidth,
	MapSplit,
	MIN_CHAT_WIDTH,
	MIN_MAP_WIDTH,
	type SplitStorage
} from './split.svelte';

/** A storage holding `value`, recording what is written. */
function memory(value: string | null = null) {
	const writes: (string | null)[] = [];
	const storage: SplitStorage = {
		read: () => value,
		write: (next) => {
			writes.push(next);
			value = next;
		}
	};
	return { storage, writes };
}

describe('clampWidth', () => {
	it('keeps the map and the chat at their minimum widths', () => {
		expect(clampWidth(100, 1200)).toBe(MIN_MAP_WIDTH);
		expect(clampWidth(1100, 1200)).toBe(1200 - MIN_CHAT_WIDTH);
		expect(clampWidth(600, 1200)).toBe(600);
	});

	it('gives the map its minimum in a row too narrow for both', () => {
		expect(clampWidth(500, 600)).toBe(MIN_MAP_WIDTH);
	});
});

describe('defaultWidth', () => {
	it('is 55 % of the row, at most 56rem', () => {
		expect(defaultWidth(1000)).toBe(550);
		expect(defaultWidth(2000)).toBe(896);
	});
});

describe('MapSplit', () => {
	it('has no width until the row is measured, then the default', () => {
		const split = new MapSplit(memory().storage);
		expect(split.width).toBeNull();
		split.rowWidth = 1000;
		expect(split.width).toBe(550);
		expect(split.percent).toBe(55);
	});

	it('follows a drag within the limits, and remembers it only when saved', () => {
		const { storage, writes } = memory();
		const split = new MapSplit(storage);
		split.rowWidth = 1000;

		split.resizeTo(600);
		expect(split.width).toBe(600);
		split.resizeTo(5000);
		expect(split.width).toBe(1000 - MIN_CHAT_WIDTH);
		expect(writes).toEqual([]);

		split.save();
		expect(writes).toEqual([String((1000 - MIN_CHAT_WIDTH) / 1000)]);
	});

	it('keeps a dragged width as a share of the row, so it follows the window', () => {
		const split = new MapSplit(memory().storage);
		split.rowWidth = 1000;
		split.resizeTo(600);
		split.rowWidth = 1500;
		expect(split.width).toBe(900);
	});

	it('starts from the remembered share, ignoring anything else', () => {
		const remembered = new MapSplit(memory('0.7').storage);
		remembered.rowWidth = 1000;
		expect(remembered.width).toBe(640); // 700, but the chat keeps its 360

		for (const junk of ['abc', '0', '1.5', '']) {
			const split = new MapSplit(memory(junk).storage);
			expect(split.share).toBeNull();
		}
	});

	it('moves by arrow keys and remembers it; a reset forgets it', () => {
		const { storage, writes } = memory();
		const split = new MapSplit(storage);
		split.nudge(32); // not measured yet: nothing
		expect(writes).toEqual([]);

		split.rowWidth = 1000;
		split.nudge(32);
		expect(split.width).toBe(582);
		expect(writes).toEqual(['0.582']);

		split.reset();
		expect(split.width).toBe(550);
		expect(writes).toEqual(['0.582', null]);
	});
});
