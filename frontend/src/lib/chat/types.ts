/** One message in the conversation history sent to the backend. */
export interface ChatMessage {
	role: 'user' | 'assistant';
	content: string;
}

/** Events streamed by POST /api/chat. Unknown event types are ignored by the client. */
export type ChatEvent =
	| { type: 'text'; delta: string }
	| { type: 'status'; message: string }
	| { type: 'error'; message: string }
	| { type: 'done' };

/** A raw Server-Sent Event: the `event:` name and the joined `data:` lines. */
export interface SseEvent {
	event: string;
	data: string;
}
