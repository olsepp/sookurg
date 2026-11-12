<script lang="ts">
	import type { DisplayMessage } from '#lib/chat/store.svelte.js';
	import Message from './Message.svelte';

	interface Props {
		messages: DisplayMessage[];
		streaming: boolean;
	}

	let { messages, streaming }: Props = $props();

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
	<ol class="mx-auto flex max-w-3xl flex-col gap-5 px-4 py-6" aria-label="Vestlus">
		{#each messages as message, i (message.id)}
			<li>
				<Message {message} streaming={streaming && i === messages.length - 1} />
			</li>
		{/each}
	</ol>
</div>
