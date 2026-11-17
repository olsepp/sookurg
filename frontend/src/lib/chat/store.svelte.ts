import { MapState } from '../map/state.svelte';
import { createHistoryApi, type HistoryApi, type StoredMessage } from '../history/api';
import { ApiError, errorMessage, MSG_UNEXPECTED } from '../http';
import { streamChat as streamChatFromBackend, toMapEvent } from './api';
import type { ChatEvent, ChatMessage, ChatRequest, MessageSource } from './types';

export type { MessageSource } from './types';

export type StreamChat = (request: ChatRequest, signal?: AbortSignal) => AsyncGenerator<ChatEvent>;

/** A message as shown in the UI. Errors, stop markers and sources are display-only. */
export interface DisplayMessage {
	id: number;
	role: 'user' | 'assistant';
	content: string;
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

export interface ChatStoreOptions {
	streamChat?: StreamChat;
	/** For opening saved conversations and the saved retry. */
	history?: Pick<HistoryApi, 'getConversation' | 'deleteLastTurn'>;
	/** True while the chat should be saved (a user is logged in). */
	saving?: () => boolean;
	/** Called on every saved turn, when the server says which conversation it is stored in. */
	onConversation?: (update: ConversationUpdate) => void;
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

/** Must match the backend's CHAT_MAX_MESSAGES. Odd, so the trimmed history starts with 'user'. */
const MAX_HISTORY_MESSAGES = 39;
/** Must match the backend's CHAT_MAX_MESSAGE_CHARS. */
export const MAX_INPUT_CHARS = 4000;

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
	/** What the map panel shows: fed by the `map` events of this conversation. */
	readonly map = new MapState();

	readonly #streamChat: StreamChat;
	readonly #history: Pick<HistoryApi, 'getConversation' | 'deleteLastTurn'>;
	readonly #saving: () => boolean;
	readonly #onConversation: (update: ConversationUpdate) => void;

	#controller: AbortController | null = null;
	#nextId = 0;
	/** Fixed by the first question (or by `open`) until `reset`; null for an empty chat. */
	#mode: 'saved' | 'anonymous' | null = null;
	/** Bumped by `open` and `reset`, so a slower earlier `open` can tell it is stale. */
	#openToken = 0;
	/** The saved retry is deleting the failed turn on the server. */
	#retrying = $state(false);

	constructor({
		streamChat = streamChatFromBackend,
		history = createHistoryApi(),
		saving = () => false,
		onConversation = () => {}
	}: ChatStoreOptions = {}) {
		this.#streamChat = streamChat;
		this.#history = history;
		this.#saving = saving;
		this.#onConversation = onConversation;
	}

	async send(text: string): Promise<void> {
		const content = text.trim();
		if (!content || this.streaming || this.loading || this.#retrying) return;
		this.notice = null;

		this.#mode ??= this.#saving() ? 'saved' : 'anonymous';
		const saved = this.#mode === 'saved';
		const request: ChatRequest = saved
			? { conversation_id: this.conversationId, message: content }
			: {
					messages: [...toHistory(this.messages), { role: 'user' as const, content }].slice(
						-MAX_HISTORY_MESSAGES
					)
				};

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
						this.map.apply(event);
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
		return this.#savedTitle ?? this.messages.find((m) => m.role === 'user')?.content ?? null;
	}

	/** The last answer failed (not stopped) and nothing is streaming: it can be retried. */
	get canRetry(): boolean {
		const [question, answer] = this.messages.slice(-2);
		return (
			!this.streaming &&
			!this.loading &&
			!this.#retrying &&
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
		if (!this.canRetry) return;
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

/**
 * Build the history to send: user/assistant pairs, skipping pairs whose answer is empty
 * (failed or stopped before any text). The backend requires strictly alternating roles.
 */
function toHistory(messages: DisplayMessage[]): ChatMessage[] {
	const history: ChatMessage[] = [];
	for (let i = 0; i + 1 < messages.length; i += 2) {
		const [question, answer] = [messages[i], messages[i + 1]];
		if (question.role !== 'user' || answer.role !== 'assistant') continue;
		if (!answer.content.trim()) continue;
		history.push({ role: 'user', content: question.content });
		history.push({ role: 'assistant', content: answer.content });
	}
	return history;
}
