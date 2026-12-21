import type { SavedMeasurements } from '../map/saved';
import { fetchOpenMap as fetchOpenMapFromBackend, type FetchStands } from '../map/api';
import { MapState, MSG_TRACK_LOCKED, type LandFetchers } from '../map/state.svelte';
import { createHistoryApi, type HistoryApi, type StoredMessage } from '../history/api';
import { ApiError, errorMessage, MSG_UNEXPECTED } from '../http';
import { streamChat as streamChatFromBackend, toMapEvent } from './api';
import { toHistory } from './history';
import type {
	ChatEvent,
	ChatRequest,
	MapEvent,
	MapOpening,
	MessageRole,
	MessageSource,
	OpenKind
} from './types';

export type { MessageSource } from './types';
export { MAX_INPUT_CHARS } from './history';

export type StreamChat = (request: ChatRequest, signal?: AbortSignal) => AsyncGenerator<ChatEvent>;

/**
 * A message as shown in the UI. Errors, stop markers and sources are display-only. A map
 * note (role `map`, spec 15 §5.4) records an opening on the map without the model.
 */
export interface DisplayMessage {
	id: number;
	role: MessageRole;
	content: string;
	/**
	 * A map note opened in this page: its map events, for the context line the next question
	 * takes along (`toHistory`). Not there for a reopened saved chat: the server builds its
	 * history.
	 */
	mapEvents?: MapEvent[];
	error?: string;
	stopped?: boolean;
	/** What the backend is doing while no text has arrived yet, e.g. "Otsin katastriüksust…". */
	status?: string;
	/** Where the answer's data came from, grouped by register, in arrival order. */
	sources?: MessageSource[];
	/** The map scope whose stands this answer listed (its `stands` map event), for stand links. */
	standsScope?: string;
	/**
	 * The server has stored this turn (saved mode): a retry must delete it there first. False
	 * when the request failed before the server stored anything (e.g. no connection).
	 */
	stored?: boolean;
}

/** What `onConversation` gets: enough to put the conversation at the top of the list. */
export interface ConversationUpdate {
	id: string;
	title: string;
	updated_at: string;
}

/** What the chat store needs of the history API. */
export type ChatHistoryApi = Pick<
	HistoryApi,
	'getConversation' | 'deleteLastTurn' | 'saveMeasurements' | 'openMapInConversation'
>;

/** An opening without the model and without storing anything (anonymous chats). */
export type FetchOpenMap = (kind: OpenKind, cadastralId: string) => Promise<MapOpening>;

/** What `openOnMap` gets: a unit, or the whole property containing it (spec 15 §5.5). */
export interface MapOpeningRequest {
	kind: OpenKind;
	cadastralId: string;
}

/** `openOnMap` while an answer streams or a chat is being opened (the button is disabled then). */
export const MSG_BUSY = 'Oota, kuni vastus on valmis.';

/** The map note's prefix, left out of a chat's title (as the backend does). */
const NOTE_PREFIX = 'Kaardil: ';

/** Shown in the map panel when the measurements couldn't be saved (spec 11 §6.4). */
export const MSG_MEASUREMENTS_NOT_SAVED = 'Mõõtmisi ja märkmeid ei õnnestunud salvestada.';

export interface ChatStoreOptions {
	streamChat?: StreamChat;
	/** For opening saved conversations, the saved retry and saving the measurements. */
	history?: ChatHistoryApi;
	/** True while the chat should be saved (a user is logged in). */
	saving?: () => boolean;
	/** Called on every saved turn, when the server says which conversation it is stored in. */
	onConversation?: (update: ConversationUpdate) => void;
	/** For `openOnMap` in an anonymous chat. */
	fetchOpenMap?: FetchOpenMap;
	/** The map's loaders (`MapState`'s first three arguments); tests pass fakes. */
	mapFetchers?: { stands?: FetchStands; propertyStands?: FetchStands; land?: LandFetchers };
}

/**
 * Add a `source` event to a message's sources: grouped by register, each detail kept once,
 * in arrival order.
 */
export function addSource(
	sources: MessageSource[],
	source: string,
	detail: string | null
): MessageSource[] {
	const existing = sources.find((s) => s.source === source);
	if (!existing) return [...sources, { source, details: detail ? [detail] : [] }];
	if (!detail || existing.details.includes(detail)) return sources;
	return sources.map((s) => (s === existing ? { source, details: [...s.details, detail] } : s));
}

/** "Maa- ja Ruumiamet, katastriregister (muudetud 17.10.2026) · Keskkonnaagentuur, …". */
export function formatSources(sources: MessageSource[]): string {
	return sources
		.map(({ source, details }) => (details.length ? `${source} (${details.join('; ')})` : source))
		.join(' · ');
}

/**
 * Chat state for one conversation at a time.
 *
 * Logged out (anonymous), the history lives in memory only and is sent whole with each
 * question. Logged in (saving), the server keeps it: only the new question is sent, and
 * `conversationId` says which saved conversation this is. A chat keeps the mode it started
 * in, so an anonymous chat stays anonymous when the user logs in halfway.
 */
export class ChatStore {
	messages = $state<DisplayMessage[]>([]);
	streaming = $state(false);
	/** The saved conversation shown, or null for a new or anonymous chat. */
	conversationId = $state<string | null>(null);
	/** The saved conversation's title, as the server named it. */
	#savedTitle = $state<string | null>(null);
	/** A saved conversation is being opened. */
	loading = $state(false);
	/** A short note for the empty chat area, e.g. "Vestlust ei leitud.". Cleared by the next action. */
	notice = $state<string | null>(null);
	/**
	 * What the map panel shows: fed by the `map` events of this conversation. The lines and
	 * areas the user measures in a saved chat are saved with it.
	 */
	readonly map: MapState;
	/** A unit or property is being opened on the map (`openOnMap`). */
	openingMap = $state(false);

	readonly #streamChat: StreamChat;
	readonly #history: ChatHistoryApi;
	readonly #saving: () => boolean;
	readonly #onConversation: (update: ConversationUpdate) => void;
	readonly #fetchOpenMap: FetchOpenMap;

	#controller: AbortController | null = null;
	#nextId = 0;
	/** Fixed by the first question (or by `open`) until `reset`; null for an empty chat. */
	#mode: 'saved' | 'anonymous' | null = null;
	/** Bumped by `open` and `reset`, so a slower earlier `open` can tell it is stale. */
	#openToken = 0;
	/** The saved retry is deleting the failed turn on the server. */
	#retrying = $state(false);
	// The next three are bookkeeping for the saves, never shown, so not reactive.
	/**
	 * Per conversation ID, the measurements last saved or tried to save in this page (null:
	 * none to save). `open()` restores these rather than the server's copy, which may be
	 * older: a save still on its way, or one that failed (spec 11 §6.2).
	 */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	readonly #latestMeasurements = new Map<string, SavedMeasurements | null>();
	/** Per conversation ID, the set waiting to be saved while an earlier save runs. */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	readonly #waitingMeasurements = new Map<string, SavedMeasurements>();
	/** The conversation IDs whose measurements are being saved. */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	readonly #savingMeasurements = new Set<string>();

	constructor({
		streamChat = streamChatFromBackend,
		history = createHistoryApi(),
		saving = () => false,
		onConversation = () => {},
		fetchOpenMap = (kind, cadastralId) => fetchOpenMapFromBackend(kind, cadastralId),
		mapFetchers = {}
	}: ChatStoreOptions = {}) {
		this.map = new MapState(mapFetchers.stands, mapFetchers.propertyStands, mapFetchers.land, () =>
			this.#saveMeasurements()
		);
		this.#fetchOpenMap = fetchOpenMap;
		this.#streamChat = streamChat;
		this.#history = history;
		this.#saving = saving;
		this.#onConversation = onConversation;
	}

	async send(text: string): Promise<void> {
		const content = text.trim();
		if (!content || this.busy || this.locked) return;
		this.notice = null;

		this.#mode ??= this.#saving() ? 'saved' : 'anonymous';
		const saved = this.#mode === 'saved';
		const request: ChatRequest = saved
			? { conversation_id: this.conversationId, message: content }
			: { messages: toHistory(this.messages, content) };

		this.messages.push({ id: this.#nextId++, role: 'user', content });
		this.messages.push({ id: this.#nextId++, role: 'assistant', content: '' });
		// Read it back from the array to get the reactive proxy, not the plain object.
		const reply = this.messages[this.messages.length - 1];

		const controller = new AbortController();
		this.#controller = controller;
		this.streaming = true;
		try {
			for await (const event of this.#streamChat(request, controller.signal)) {
				// Not after a stop, "Uus vestlus" or opening another chat: events already read
				// may still come out.
				const current = !controller.signal.aborted;
				if (event.type === 'text') {
					reply.content += event.delta;
					reply.status = undefined;
				} else if (event.type === 'status') reply.status = event.message;
				else if (event.type === 'conversation') {
					reply.stored = true;
					if (current) this.#conversation(event.id, event.title);
				} else if (event.type === 'map') {
					if (current) {
						this.#applyMapEvent(event);
						if (event.layer === 'stands') reply.standsScope = event.scope;
					}
				} else if (event.type === 'source') {
					reply.sources = addSource(reply.sources ?? [], event.source, event.detail);
				} else if (event.type === 'error') reply.error = event.message;
			}
		} catch (error) {
			if (controller.signal.aborted) reply.stopped = true;
			else reply.error = errorMessage(error);
		} finally {
			reply.status = undefined;
			if (this.#controller === controller) {
				this.#controller = null;
				this.streaming = false;
			}
		}
	}

	/** An answer's or an opening's map event. */
	#applyMapEvent(event: MapEvent): void {
		const scope = this.map.scope;
		const { measurements, areas, notes } = this.map;
		const measured = measurements.length > 0 || areas.length > 0 || notes.length > 0;
		this.map.apply(event);
		// The event switched the scope, which dropped the measurements and the notes: none now.
		if (measured && this.map.scope !== scope) this.#saveMeasurements();
	}

	/**
	 * An answer streams, a chat is being opened, retried or a map opening is on its way. The
	 * map panel's "Alusta" waits for it (spec 15 §7.4).
	 */
	get busy(): boolean {
		return this.streaming || this.loading || this.#retrying || this.openingMap;
	}

	/**
	 * A track is being recorded: the app is locked to the map (spec 15 §7.4). Every action
	 * that could switch the map or leave the chat (`send`, `retry`, `openOnMap`, `open`,
	 * `reset`) does nothing meanwhile, and the controls are disabled.
	 */
	get locked(): boolean {
		return this.map.recording;
	}

	/**
	 * "Ava katastriüksus" / "Ava kogu kinnistu" (spec 15 §5.5): put a unit or its property on
	 * the map without the model. In the chat's mode, as a message: saved (logged in, the chat
	 * saved or empty) stores it as a map note, and a new chat gets its ID as from the first
	 * `conversation` event; anonymous keeps the note in the page only. The note joins the
	 * messages, its events go to the map as an answer's would, and the map opens with the
	 * stands. Returns null when done, else the text to show (nothing changed).
	 */
	async openOnMap({ kind, cadastralId }: MapOpeningRequest): Promise<string | null> {
		if (this.locked) return MSG_TRACK_LOCKED;
		if (this.busy) return MSG_BUSY;
		const mode = this.#mode ?? (this.#saving() ? 'saved' : 'anonymous');
		const token = this.#openToken;
		this.notice = null;
		this.openingMap = true;
		let opening: MapOpening;
		let conversation: { id: string; title: string } | null = null;
		try {
			if (mode === 'saved') {
				const saved = await this.#history.openMapInConversation(
					this.conversationId,
					kind,
					cadastralId
				);
				({ conversation } = saved);
				opening = saved;
			} else {
				opening = await this.#fetchOpenMap(kind, cadastralId);
			}
		} catch (error) {
			return errorMessage(error);
		} finally {
			this.openingMap = false;
		}
		// "Uus vestlus" or another chat meanwhile: this one is gone. (A saved note is stored in
		// its chat all the same, and shows when that chat is opened.)
		if (token !== this.#openToken) return null;

		this.#mode = mode;
		if (conversation) this.#conversation(conversation.id, conversation.title);
		const events = opening.events.flatMap((raw) => toMapEvent(raw) ?? []);
		const sources = opening.citations.reduce<MessageSource[]>(
			(all, { source, detail }) => addSource(all, source, detail),
			[]
		);
		this.messages.push({
			id: this.#nextId++,
			role: 'map',
			content: opening.title,
			mapEvents: events,
			sources: sources.length ? sources : undefined
		});
		for (const event of events) this.#applyMapEvent(event);
		this.map.show();
		this.map.setStandsVisible(true);
		return null;
	}

	#conversation(id: string, title: string): void {
		this.conversationId ??= id;
		if (this.conversationId !== id) return; // can't happen, but never mix two chats
		this.#savedTitle = title;
		// Only a timestamp string, never kept as state.
		// eslint-disable-next-line svelte/prefer-svelte-reactivity
		this.#onConversation({ id, title, updated_at: new Date().toISOString() });
	}

	/**
	 * What to call this chat in the header: the saved title, else the first question (an
	 * anonymous chat, or a saved one before the server has named it). Null for an empty chat.
	 */
	get title(): string | null {
		if (this.#savedTitle !== null) return this.#savedTitle;
		const first = this.messages.find((m) => m.role === 'user' || m.role === 'map');
		if (!first) return null;
		// A chat started with an opening is named after it, as the backend names a saved one.
		return first.role === 'map' && first.content.startsWith(NOTE_PREFIX)
			? first.content.slice(NOTE_PREFIX.length)
			: first.content;
	}

	/** The last answer failed (not stopped) and nothing is streaming: it can be retried. */
	get canRetry(): boolean {
		const [question, answer] = this.messages.slice(-2);
		return (
			!this.busy &&
			question?.role === 'user' &&
			answer?.role === 'assistant' &&
			Boolean(answer.error) &&
			!answer.stopped
		);
	}

	/**
	 * "Proovi uuesti": drop the failed question and answer, ask the same question again.
	 * In a saved chat the server has stored them too: delete them there first, and if that
	 * fails, show why on the answer and send nothing.
	 */
	async retry(): Promise<void> {
		if (!this.canRetry || this.locked) return;
		const question = this.messages[this.messages.length - 2];
		const answer = this.messages[this.messages.length - 1];

		const id = this.conversationId;
		if (answer.stored && id !== null) {
			const token = this.#openToken;
			this.#retrying = true;
			try {
				await this.#history.deleteLastTurn(id);
			} catch (error) {
				if (token === this.#openToken) answer.error = errorMessage(error);
				return;
			} finally {
				this.#retrying = false;
			}
			if (token !== this.#openToken) return; // another chat was opened meanwhile
		}

		this.messages.splice(-2, 2);
		await this.send(question.content);
	}

	stop(): void {
		this.#controller?.abort();
	}

	/**
	 * Show a saved conversation: its messages, sources and stand links, and the map as it was
	 * at the end (without asking the registries again). Throws an `ApiError` to show, e.g.
	 * "Vestlust ei leitud." (404). A result that arrives after another `open` or `reset` is
	 * dropped.
	 */
	async open(id: string): Promise<void> {
		if (this.locked) return;
		this.#clear();
		const token = this.#openToken;
		this.conversationId = id;
		this.#mode = 'saved';
		this.loading = true;
		try {
			const conversation = await this.#history.getConversation(id);
			if (token !== this.#openToken) return;
			this.#savedTitle = conversation.title;
			this.messages = conversation.messages.map((m) => this.#toDisplay(m));
			for (const raw of conversation.map_events) {
				const event = toMapEvent(raw);
				if (event) this.map.apply(event);
			}
			// The set last saved in this page, even an empty one, wins over the server's copy.
			const latest = this.#latestMeasurements;
			this.map.restoreMeasurements(latest.has(id) ? latest.get(id) : conversation.measurements);
		} catch (error) {
			if (token !== this.#openToken) return;
			this.conversationId = null;
			this.#mode = null;
			throw error instanceof ApiError ? error : new ApiError(MSG_UNEXPECTED);
		} finally {
			if (token === this.#openToken) this.loading = false;
		}
	}

	/** "Uus vestlus": an empty chat, not saved anywhere yet. */
	reset(): void {
		if (this.locked) return;
		this.#clear();
		this.conversationId = null;
		this.#mode = null;
		this.loading = false;
	}

	#clear(): void {
		this.stop();
		this.notice = null;
		this.#openToken++;
		this.#savedTitle = null;
		this.messages = [];
		this.map.clear();
		this.map.measurementsSaveError = null;
	}

	/**
	 * The user changed the measurements, or an answer dropped them: save the map's set with
	 * the conversation shown, if it is a saved one.
	 */
	#saveMeasurements(): void {
		const id = this.conversationId;
		if (this.#mode !== 'saved' || id === null) return;
		const measurements = this.map.savedMeasurements();
		this.#latestMeasurements.set(id, measurements);
		if (measurements === null) return; // no scope: nothing was measured
		this.#waitingMeasurements.set(id, measurements); // in place of an older waiting one
		if (!this.#savingMeasurements.has(id)) void this.#sendMeasurements(id);
	}

	/**
	 * Save conversation `id`'s waiting sets one at a time, until none is waiting: one request
	 * at a time per conversation, and the last set goes last. Keeps going when another chat is
	 * opened. No retry: the next change saves the whole set again.
	 */
	async #sendMeasurements(id: string): Promise<void> {
		this.#savingMeasurements.add(id);
		try {
			for (
				let measurements = this.#waitingMeasurements.get(id);
				measurements !== undefined;
				measurements = this.#waitingMeasurements.get(id)
			) {
				this.#waitingMeasurements.delete(id);
				let error: string | null = null;
				try {
					await this.#history.saveMeasurements(id, measurements);
				} catch (failure) {
					// The chat was deleted meanwhile (404), or the user logged out (401): the
					// page moves on by itself.
					const status = failure instanceof ApiError ? failure.status : null;
					if (status === 404 || status === 401) continue;
					error = MSG_MEASUREMENTS_NOT_SAVED;
				}
				if (this.conversationId === id) this.map.measurementsSaveError = error;
			}
		} finally {
			this.#savingMeasurements.delete(id);
		}
	}

	#toDisplay(row: StoredMessage): DisplayMessage {
		return {
			id: this.#nextId++,
			role: row.role,
			content: row.content,
			error: row.error ?? undefined,
			stopped: row.stopped || undefined,
			sources: row.sources.length ? row.sources : undefined,
			standsScope: row.stands_scope ?? undefined,
			stored: row.role === 'assistant' ? true : undefined
		};
	}
}
