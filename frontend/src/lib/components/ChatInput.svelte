<script lang="ts">
	import type { Snippet } from 'svelte';
	import { MAX_INPUT_CHARS } from '#lib/chat/store.svelte.js';
	import { MSG_TRACK_LOCKED } from '#lib/map/state.svelte.js';
	import Crane from './Crane.svelte';

	interface Props {
		streaming: boolean;
		onsend: (text: string) => void;
		onstop: () => void;
		/** Extra buttons between the message box and the send button. */
		actions?: Snippet;
		/** A track records (spec 15 §7.4): nothing can be asked. */
		locked?: boolean;
	}

	let { streaming, onsend, onstop, actions, locked = false }: Props = $props();

	let text = $state('');

	const canSend = $derived(!streaming && !locked && text.trim().length > 0);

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

<form onsubmit={submit} class="bg-stone-50">
	<div class="mx-auto max-w-3xl px-4 pb-4">
		<!-- The crane stands on the edge of the message box; it pecks while an answer is prepared. -->
		<div class="flex items-end pl-4">
			<Crane working={streaming} cell={3} />
		</div>

		<div
			class="flex items-end gap-1.5 rounded-2xl border border-stone-300 bg-white p-1.5 shadow-[0_1px_2px_rgb(28_25_23/0.06),0_4px_12px_-4px_rgb(28_25_23/0.08)] transition-colors focus-within:border-emerald-700 focus-within:ring-1 focus-within:ring-emerald-700"
		>
			<label for="chat-input" class="sr-only">Sinu küsimus</label>
			<textarea
				id="chat-input"
				{@attach focusWhenIdle}
				bind:value={text}
				{onkeydown}
				rows="1"
				maxlength={MAX_INPUT_CHARS}
				disabled={locked}
				placeholder={locked ? 'Rada salvestub. Lõpeta rada, et küsida.' : 'Küsi metsa kohta…'}
				class="field-sizing-content max-h-48 min-h-10 flex-1 resize-none border-0 bg-transparent px-2.5 py-2 text-stone-900 placeholder:text-stone-400 focus:ring-0 disabled:cursor-not-allowed"
			></textarea>
			{@render actions?.()}
			{#if streaming}
				<button
					type="button"
					onclick={onstop}
					aria-label="Peata"
					title="Peata vastamine"
					class="grid size-10 shrink-0 place-items-center rounded-xl border border-stone-300 text-stone-700 hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
				>
					<svg viewBox="0 0 24 24" class="size-4" aria-hidden="true">
						<rect x="5" y="5" width="14" height="14" rx="2.5" fill="currentColor" />
					</svg>
				</button>
			{:else}
				<button
					type="submit"
					disabled={!canSend}
					aria-label="Saada"
					title={locked ? MSG_TRACK_LOCKED : 'Saada (Enter)'}
					class="grid size-10 shrink-0 place-items-center rounded-xl bg-emerald-800 text-white hover:bg-emerald-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 disabled:cursor-not-allowed disabled:bg-stone-200 disabled:text-stone-400"
				>
					<svg
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2.2"
						stroke-linecap="round"
						stroke-linejoin="round"
						class="size-5"
						aria-hidden="true"
					>
						<path d="M12 19V5M5.5 11.5 12 5l6.5 6.5" />
					</svg>
				</button>
			{/if}
		</div>
	</div>
</form>
