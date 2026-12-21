import { errorMessage } from '../http';
import { createHistoryApi, type ConversationSummary, type HistoryApi } from './api';

export type HistoryStatus = 'idle' | 'loading' | 'error';

/** How long typing in the search box waits before asking the server. */
export const SEARCH_DEBOUNCE_MS = 250;

/**
 * The logged-in user's saved conversations for the sidebar: the list (or the search result),
 * and the rename and delete actions. One instance for the app, created in the root layout.
 *
 * Rename and delete are optimistic: the list changes at once and is put back, with
 * `actionError` set, if the request fails.
 */
export class HistoryStore {
	items = $state<ConversationSummary[]>([]);
	/** The text in the search box. */
	query = $state('');
	/** The (trimmed) query `items` were listed with: '' for the full list. */
	listedQuery = $state('');
	status = $state<HistoryStatus>('idle');
	/** Why the last `refresh` failed (status `error`). */
	error = $state<string | null>(null);
	/** Why the last rename or delete failed; cleared by the next action. */
	actionError = $state<string | null>(null);

	readonly #api: HistoryApi;
	readonly #locked: () => boolean;
	#request: AbortController | null = null;
	#debounce: ReturnType<typeof setTimeout> | undefined;

	/**
	 * `locked`: true while a track records (spec 15 §7.4): rename and delete do nothing then,
	 * as deleting the chat shown would leave it.
	 */
	constructor(
		api: HistoryApi = createHistoryApi(),
		{ locked = () => false }: { locked?: () => boolean } = {}
	) {
		this.#api = api;
		this.#locked = locked;
	}

	/** List again with the current query, aborting a request that is still running. */
	async refresh(): Promise<void> {
		clearTimeout(this.#debounce);
		this.#request?.abort();
		const request = new AbortController();
		this.#request = request;

		const query = this.query.trim();
		this.status = 'loading';
		try {
			const items = await this.#api.listConversations(query, request.signal);
			if (this.#request !== request) return;
			this.items = items;
			this.listedQuery = query;
			this.status = 'idle';
			this.error = null;
		} catch (error) {
			if (this.#request !== request) return;
			this.status = 'error';
			this.error = errorMessage(error);
		} finally {
			if (this.#request === request) this.#request = null;
		}
	}

	/** The search box changed: list again once the typing pauses. */
	setQuery(query: string): void {
		this.query = query;
		clearTimeout(this.#debounce);
		this.#debounce = setTimeout(() => void this.refresh(), SEARCH_DEBOUNCE_MS);
	}

	/**
	 * A saved turn started in this conversation: put it first, replacing the old row, so the
	 * sidebar updates without asking the server. While a search is shown, a conversation that
	 * isn't in the result is left out (it may not match).
	 */
	upsert(update: Pick<ConversationSummary, 'id' | 'title' | 'updated_at'>): void {
		const existing = this.items.find((item) => item.id === update.id);
		if (!existing && this.listedQuery) return;
		const item: ConversationSummary = {
			id: update.id,
			title: update.title,
			updated_at: update.updated_at,
			created_at: existing?.created_at ?? update.updated_at
		};
		this.items = [item, ...this.items.filter((i) => i.id !== update.id)];
	}

	/** Returns false if the rename failed (the old title is back) or the app is locked. */
	async rename(id: string, title: string): Promise<boolean> {
		if (this.#locked()) return false;
		const clean = title.trim().replace(/\s+/g, ' ');
		const before = this.items.find((item) => item.id === id);
		if (!before || !clean || clean === before.title) return true;

		this.actionError = null;
		this.#replace(id, { ...before, title: clean });
		try {
			const renamed = await this.#api.renameConversation(id, clean);
			this.#replace(id, renamed);
			return true;
		} catch (error) {
			this.#replace(id, before);
			this.actionError = errorMessage(error);
			return false;
		}
	}

	/** Returns false if the delete failed (the row is back in its place) or the app is locked. */
	async remove(id: string): Promise<boolean> {
		if (this.#locked()) return false;
		const index = this.items.findIndex((item) => item.id === id);
		if (index === -1) return true;
		const removed = this.items[index];

		this.actionError = null;
		this.items = this.items.filter((item) => item.id !== id);
		try {
			await this.#api.deleteConversation(id);
			return true;
		} catch (error) {
			if (!this.items.some((item) => item.id === id)) {
				const items = [...this.items];
				items.splice(Math.min(index, items.length), 0, removed);
				this.items = items;
			}
			this.actionError = errorMessage(error);
			return false;
		}
	}

	/** "Kustuta kõik vestlused". Returns false if it failed (the list is back) or the app is locked. */
	async clear(): Promise<boolean> {
		if (this.#locked()) return false;
		const before = this.items;
		this.actionError = null;
		this.items = [];
		try {
			await this.#api.deleteAllConversations();
			return true;
		} catch (error) {
			this.items = before;
			this.actionError = errorMessage(error);
			return false;
		}
	}

	/** Logged out: forget everything. */
	reset(): void {
		clearTimeout(this.#debounce);
		this.#request?.abort();
		this.#request = null;
		this.items = [];
		this.query = '';
		this.listedQuery = '';
		this.status = 'idle';
		this.error = null;
		this.actionError = null;
	}

	#replace(id: string, item: ConversationSummary): void {
		this.items = this.items.map((i) => (i.id === id ? item : i));
	}
}
