import { MapState } from '../map/state.svelte';
import { ChatRequestError, streamChat as streamChatFromBackend } from './api';
import type { ChatMessage } from './types';

export type StreamChat = typeof streamChatFromBackend;

/** One register an answer's data came from, with its date notes (each kept once). */
export interface MessageSource {
	source: string;
	details: string[];
}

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
	/** The parcel whose stands this answer listed (its `stands` map event), for stand links. */
	standsParcel?: string;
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

/** Chat state for one conversation. History lives in memory only and is lost on reload. */
export class ChatStore {
	messages = $state<DisplayMessage[]>([]);
	streaming = $state(false);
	/** What the map panel shows: fed by the `map` events of this conversation. */
	readonly map = new MapState();

	readonly #streamChat: StreamChat;
	#controller: AbortController | null = null;
	#nextId = 0;

	constructor(streamChat: StreamChat = streamChatFromBackend) {
		this.#streamChat = streamChat;
	}

	async send(text: string): Promise<void> {
		const content = text.trim();
		if (!content || this.streaming) return;

		const history = [...toHistory(this.messages), { role: 'user' as const, content }];

		this.messages.push({ id: this.#nextId++, role: 'user', content });
		this.messages.push({ id: this.#nextId++, role: 'assistant', content: '' });
		// Read it back from the array to get the reactive proxy, not the plain object.
		const reply = this.messages[this.messages.length - 1];

		const controller = new AbortController();
		this.#controller = controller;
		this.streaming = true;
		try {
			for await (const event of this.#streamChat(
				history.slice(-MAX_HISTORY_MESSAGES),
				controller.signal
			)) {
				if (event.type === 'text') {
					reply.content += event.delta;
					reply.status = undefined;
				} else if (event.type === 'status') reply.status = event.message;
				else if (event.type === 'map') {
					// Not after a stop or "Uus vestlus": events already read may still come out.
					if (!controller.signal.aborted) {
						this.map.apply(event);
						if (event.layer === 'stands') reply.standsParcel = event.cadastral_id;
					}
				} else if (event.type === 'source') {
					reply.sources = addSource(reply.sources ?? [], event.source, event.detail);
				} else if (event.type === 'error') reply.error = event.message;
			}
		} catch (error) {
			if (controller.signal.aborted) reply.stopped = true;
			else if (error instanceof ChatRequestError) reply.error = error.message;
			else reply.error = 'Tekkis ootamatu viga. Proovi uuesti.';
		} finally {
			reply.status = undefined;
			if (this.#controller === controller) {
				this.#controller = null;
				this.streaming = false;
			}
		}
	}

	/** The last answer failed (not stopped) and nothing is streaming: it can be retried. */
	get canRetry(): boolean {
		const [question, answer] = this.messages.slice(-2);
		return (
			!this.streaming &&
			question?.role === 'user' &&
			answer?.role === 'assistant' &&
			Boolean(answer.error) &&
			!answer.stopped
		);
	}

	/** "Proovi uuesti": drop the failed question and answer, ask the same question again. */
	async retry(): Promise<void> {
		if (!this.canRetry) return;
		const question = this.messages[this.messages.length - 2];
		this.messages.splice(-2, 2);
		await this.send(question.content);
	}

	stop(): void {
		this.#controller?.abort();
	}

	reset(): void {
		this.stop();
		this.messages = [];
		this.map.clear();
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
