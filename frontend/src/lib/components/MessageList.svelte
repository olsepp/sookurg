<script lang="ts">
	import type { DisplayMessage } from '#lib/chat/store.svelte.js';
	import type { MapState } from '#lib/map/state.svelte.js';
	import Message from './Message.svelte';

	interface Props {
		messages: DisplayMessage[];
		streaming: boolean;
		/** The conversation's map, for stand links in answers. */
		map?: MapState;
		/** Set when the last answer failed and can be asked again. */
		onretry?: () => void;
		/** A track records (spec 15 §7.4): the retry button and map notes are disabled. */
		locked?: boolean;
	}

	let { messages, streaming, map, onretry, locked = false }: Props = $props();

	/** Follow new text only while the user is at the bottom; don't fight them scrolling up. */
	let followBottom = true;

	function onscroll(event: Event & { currentTarget: HTMLElement }) {
		const el = event.currentTarget;
		followBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
	}

	/** Attachment: re-runs when a message is added or the last one grows. */
	function autoScroll(el: HTMLElement) {
		const last = messages.at(-1);
		void [messages.length, last?.content, last?.status, last?.error, last?.stopped];
		if (last?.role === 'user') followBottom = true;
		if (followBottom) el.scrollTop = el.scrollHeight;
	}
</script>

<div {@attach autoScroll} {onscroll} class="min-h-0 flex-1 overflow-y-auto">
	<ol class="mx-auto flex max-w-3xl flex-col gap-7 px-4 py-6" aria-label="Vestlus">
		{#each messages as message, i (message.id)}
			{@const last = i === messages.length - 1}
			<li>
				<Message
					{message}
					{map}
					{locked}
					streaming={streaming && last}
					onretry={last ? onretry : undefined}
				/>
			</li>
		{/each}
	</ol>
</div>
