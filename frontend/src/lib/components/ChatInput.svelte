<script lang="ts">
	import type { Snippet } from 'svelte';
	import { MAX_INPUT_CHARS } from '#lib/chat/store.svelte.js';

	interface Props {
		streaming: boolean;
		onsend: (text: string) => void;
		onstop: () => void;
		/** Extra buttons between the message box and the send button. */
		actions?: Snippet;
	}

	let { streaming, onsend, onstop, actions }: Props = $props();

	let text = $state('');

	const canSend = $derived(!streaming && text.trim().length > 0);

	function submit(event?: SubmitEvent) {
		event?.preventDefault();
		if (!canSend) return;
		onsend(text);
		text = '';
	}

	function onkeydown(event: KeyboardEvent) {
		// Enter sends, Shift+Enter adds a new line. Don't send while an IME is composing.
		if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
			event.preventDefault();
			submit();
		}
	}

	/** Attachment: put the cursor back in the box when an answer finishes (and on load). */
	function focusWhenIdle(el: HTMLTextAreaElement) {
		if (!streaming) el.focus();
	}
</script>

<form onsubmit={submit} class="border-t border-stone-200 bg-white">
	<div class="mx-auto flex max-w-3xl items-end gap-2 px-4 py-3">
		<label for="chat-input" class="sr-only">Sinu küsimus</label>
		<textarea
			id="chat-input"
			{@attach focusWhenIdle}
			bind:value={text}
			{onkeydown}
			rows="1"
			maxlength={MAX_INPUT_CHARS}
			placeholder="Küsi metsanduse kohta…"
			class="field-sizing-content max-h-48 min-h-11 flex-1 resize-none rounded-xl border-stone-300 px-3.5 py-2.5 focus:border-emerald-700 focus:ring-emerald-700"
		></textarea>
		{@render actions?.()}
		{#if streaming}
			<button
				type="button"
				onclick={onstop}
				class="h-11 rounded-xl border border-stone-300 px-4 font-medium text-stone-700 hover:bg-stone-100"
			>
				Peata
			</button>
		{:else}
			<button
				type="submit"
				disabled={!canSend}
				class="h-11 rounded-xl bg-emerald-800 px-4 font-medium text-white hover:bg-emerald-900 disabled:cursor-not-allowed disabled:opacity-40"
			>
				Saada
			</button>
		{/if}
	</div>
</form>
