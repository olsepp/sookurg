import { MapState } from '../map/state.svelte';
import { ChatRequestError, streamChat } from './api';
import type { ChatMessage } from './types';

/** A message as shown in the UI. Errors and stop markers are display-only. */
export interface DisplayMessage {
	id: number;
	role: 'user' | 'assistant';
	content: string;
	error?: string;
	stopped?: boolean;
	/** What the backend is doing while no text has arrived yet, e.g. "Otsin katastriüksust…". */
	status?: string;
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

	#controller: AbortController | null = null;
	#nextId = 0;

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
			for await (const event of streamChat(
				history.slice(-MAX_HISTORY_MESSAGES),
				controller.signal
			)) {
				if (event.type === 'text') {
					reply.content += event.delta;
					reply.status = undefined;
				} else if (event.type === 'status') reply.status = event.message;
				else if (event.type === 'map') {
					// Not after a stop or "Uus vestlus": events already read may still come out.
					if (!controller.signal.aborted) this.map.apply(event);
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
