<script lang="ts">
	import { untrack } from 'svelte';
	import { MAX_NOTE_CHARS } from '#lib/map/notes.js';
	import { smoothFade } from '#lib/motion.js';

	/**
	 * The note box (spec 14 §6.3): writing a new note or editing one, in the middle of the map
	 * with the map dimmed behind it. An ordinary element above the map, not an OpenLayers
	 * overlay, so the map never takes its keys or clicks. Escape is the panel's (its order of
	 * Escapes); the panel calls `oncancel` for it.
	 */
	interface Props {
		/** "Uus märge" or "Muuda märget". */
		heading: string;
		/** The text the box starts with. */
		text: string;
		/** "Salvesta" or Ctrl/⌘+Enter, with a text that isn't blank. */
		onsave: (text: string) => void;
		/** "Loobu". */
		oncancel: () => void;
		/** A click on the dim layer, beside the box: with whatever is written. */
		onbackdrop: (text: string) => void;
	}

	let { heading, text, onsave, oncancel, onbackdrop }: Props = $props();

	const id = $props.id();
	/** Only the starting text: what is typed is the box's own. */
	let value = $state(untrack(() => text));
	const blank = $derived(value.trim() === '');
	/** The counter shows near the limit only. */
	const COUNTER_FROM = 400;

	let box = $state<HTMLElement>();
	/** The press started on the dim layer, not in the box (a text selection can end outside). */
	let pressedBeside = false;

	function save() {
		if (!blank) onsave(value);
	}

	/** Focused on opening, with the cursor after the text. */
	function focusAtEnd(textarea: HTMLTextAreaElement) {
		textarea.focus();
		textarea.setSelectionRange(textarea.value.length, textarea.value.length);
	}

	function textKey(event: KeyboardEvent) {
		// Ctrl/⌘+Enter saves; plain Enter is a line break.
		if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
			event.preventDefault();
			save();
		}
	}

	/** Tab and Shift+Tab go round the box's own fields and buttons. */
	function trapTab(event: KeyboardEvent) {
		if (event.key !== 'Tab' || !box) return;
		const stops = [...box.querySelectorAll<HTMLElement>('textarea, button:not(:disabled)')];
		const first = stops[0];
		const last = stops[stops.length - 1];
		if (event.shiftKey && document.activeElement === first) {
			event.preventDefault();
			last.focus();
		} else if (!event.shiftKey && document.activeElement === last) {
			event.preventDefault();
			first.focus();
		}
	}
</script>

<!-- The dim layer covers the whole map and its controls, so nothing behind can be clicked.
     On a touch screen the box sits near the top, where the on-screen keyboard can't cover
     "Salvesta". -->
<div
	in:smoothFade
	role="presentation"
	data-testid="note-backdrop"
	onpointerdown={(event) => (pressedBeside = event.target === event.currentTarget)}
	onclick={(event) => {
		if (pressedBeside && event.target === event.currentTarget) onbackdrop(value);
		pressedBeside = false;
	}}
	class="absolute inset-0 z-10 flex items-center justify-center bg-stone-900/40 px-4 pointer-coarse:items-start pointer-coarse:pt-4"
>
	<div
		bind:this={box}
		role="dialog"
		aria-modal="true"
		aria-labelledby="{id}-heading"
		tabindex="-1"
		onkeydown={trapTab}
		class="flex w-full max-w-sm flex-col gap-2.5 rounded-xl bg-white p-3 text-sm text-stone-700 shadow-xl ring-1 ring-stone-900/10"
	>
		<h3 id="{id}-heading" class="font-semibold text-stone-900">{heading}</h3>
		<textarea
			bind:value
			{@attach focusAtEnd}
			onkeydown={textKey}
			aria-label="Märke tekst"
			maxlength={MAX_NOTE_CHARS}
			rows="4"
			class="field-sizing-content max-h-[calc(10lh+1rem)] min-h-[calc(4lh+1rem)] w-full resize-none rounded-lg border-stone-300 px-2.5 py-2 text-sm text-stone-900 focus:border-emerald-700 focus:ring-emerald-700"
		></textarea>
		<div class="flex items-center gap-2">
			{#if value.length > COUNTER_FROM}
				<span class="text-xs text-stone-500 tabular-nums" aria-live="polite">
					{value.length} / {MAX_NOTE_CHARS}
				</span>
			{/if}
			<button
				type="button"
				onclick={save}
				disabled={blank}
				title="Salvesta (Ctrl+Enter)"
				class="ml-auto rounded-lg bg-emerald-800 px-3 py-1.5 font-medium text-white hover:bg-emerald-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 disabled:cursor-not-allowed disabled:bg-stone-200 disabled:text-stone-400"
			>
				Salvesta
			</button>
			<button
				type="button"
				onclick={oncancel}
				class="rounded-lg px-3 py-1.5 font-medium text-stone-700 ring-1 ring-stone-300 ring-inset hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
			>
				Loobu
			</button>
		</div>
	</div>
</div>
