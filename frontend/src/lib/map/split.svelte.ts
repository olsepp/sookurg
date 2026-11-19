/**
 * How wide the map panel is beside the chat (side by side, from `lg` up): the default, or
 * what the user dragged it to. A dragged width is kept as a share of the chat row, so it
 * follows the window, and remembered in this browser.
 */

/** The map is never narrower than this (px). */
export const MIN_MAP_WIDTH = 320;
/** Nor the chat beside it. */
export const MIN_CHAT_WIDTH = 360;
/** The default: 55 % of the row, at most 56rem (as the panel was before it could be resized). */
const DEFAULT_SHARE = 0.55;
const DEFAULT_MAX_WIDTH = 896;
/** One arrow key press on the handle (px); with Shift four times this. */
export const KEY_STEP = 32;

export const STORAGE_KEY = 'sookurg.mapShare';

/** Where the dragged share is remembered; never throws. */
export interface SplitStorage {
	read(): string | null;
	/** null forgets it. */
	write(value: string | null): void;
}

/** `localStorage`, when the browser allows it (not in private mode with blocked storage). */
export const browserStorage: SplitStorage = {
	read() {
		try {
			return localStorage.getItem(STORAGE_KEY);
		} catch {
			return null;
		}
	},
	write(value) {
		try {
			if (value === null) localStorage.removeItem(STORAGE_KEY);
			else localStorage.setItem(STORAGE_KEY, value);
		} catch {
			// Not remembered, that's all.
		}
	}
};

/** `px` within the limits for a row `row` px wide; the chat's minimum wins over the map's. */
export function clampWidth(px: number, row: number): number {
	const max = Math.max(MIN_MAP_WIDTH, row - MIN_CHAT_WIDTH);
	return Math.min(Math.max(px, MIN_MAP_WIDTH), max);
}

/** The map's width before the user drags it. */
export function defaultWidth(row: number): number {
	return clampWidth(Math.min(DEFAULT_MAX_WIDTH, row * DEFAULT_SHARE), row);
}

export class MapSplit {
	/** The chat row's width (px), measured by the chat panel; 0 until then. */
	rowWidth = $state(0);
	/** The map's share of the row as dragged; null for the default. */
	share = $state<number | null>(null);

	readonly #storage: SplitStorage;

	constructor(storage: SplitStorage = browserStorage) {
		this.#storage = storage;
		const stored = Number(storage.read() ?? NaN);
		if (stored > 0 && stored < 1) this.share = stored;
	}

	/** The map's width (px); null until the row is measured (the panel's CSS default then). */
	readonly width: number | null = $derived.by(() => {
		const row = this.rowWidth;
		if (row <= 0) return null;
		return this.share === null ? defaultWidth(row) : clampWidth(this.share * row, row);
	});

	/** The map's width as a whole percent of the row, for the handle's `aria-valuenow`. */
	readonly percent: number | null = $derived(
		this.width === null ? null : Math.round((this.width / this.rowWidth) * 100)
	);

	/** While dragging: the map `px` wide, within the limits. Not remembered until `save()`. */
	resizeTo(px: number): void {
		if (this.rowWidth <= 0) return;
		this.share = clampWidth(px, this.rowWidth) / this.rowWidth;
	}

	/** Remember the width (the drag ended). */
	save(): void {
		this.#storage.write(this.share === null ? null : String(this.share));
	}

	/** An arrow key on the handle: `px` wider (or narrower, if negative), remembered. */
	nudge(px: number): void {
		if (this.width === null) return;
		this.resizeTo(this.width + px);
		this.save();
	}

	/** A double click on the handle: back to the default width, forgotten. */
	reset(): void {
		this.share = null;
		this.save();
	}
}
