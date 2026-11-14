<script lang="ts">
	import { SvelteSet } from 'svelte/reactivity';
	import { renderMarkdown } from '#lib/chat/markdown.js';
	import { formatSources, type DisplayMessage } from '#lib/chat/store.svelte.js';
	import { enhanceTables, tableAction } from '#lib/chat/tables.js';
	import type { MapState } from '#lib/map/state.svelte.js';

	interface Props {
		message: DisplayMessage;
		/** True while this message is the answer currently streaming in. */
		streaming?: boolean;
		/** The conversation's map: stand names in this answer's tables link to it. */
		map?: MapState;
		/** Set when this answer failed and can be asked again ("Proovi uuesti"). */
		onretry?: () => void;
	}

	let { message, streaming = false, map, onretry }: Props = $props();

	const html = $derived(message.role === 'assistant' ? renderMarkdown(message.content) : '');

	/**
	 * Stand names that may become links: only while the map shows the stands of the parcel this
	 * answer listed. On another parcel the links turn back into text, so a click never points
	 * at a stand of the wrong parcel.
	 */
	const standNames = $derived(
		map && message.standsParcel && map.cadastralId === message.standsParcel && map.stands
			? map.standNames
			: null
	);

	/** Indexes of the tables the user expanded; kept across re-renders while streaming. */
	const expanded = new SvelteSet<number>();

	let prose = $state<HTMLElement>();

	// After each render of the HTML (and when the options change), enhance the tables.
	$effect(() => {
		void html;
		if (!prose) return;
		enhanceTables(prose, { collapse: !streaming, expanded, standNames });
	});

	/** One listener for all stand links and table buttons, so re-renders need no re-binding. */
	function onclick(event: MouseEvent) {
		const action = tableAction(event.target);
		if (action?.type === 'stand') map?.focusStand(action.name);
		else if (action?.type === 'toggle') {
			if (expanded.has(action.index)) expanded.delete(action.index);
			else expanded.add(action.index);
		}
	}
</script>

{#if message.role === 'user'}
	<div class="flex justify-end">
		<p
			class="max-w-[85%] rounded-2xl rounded-br-sm bg-emerald-800 px-4 py-2.5 whitespace-pre-wrap text-white"
		>
			{message.content}
		</p>
	</div>
{:else}
	<div class="flex justify-start">
		<div class="max-w-full min-w-0 flex-1">
			{#if message.content}
				<!-- The click handler only delegates clicks of the buttons inside (keyboard works on them). -->
				<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
				<div
					bind:this={prose}
					{onclick}
					class="prose prose-sm max-w-none prose-stone prose-a:text-emerald-800 prose-table:text-sm"
				>
					<!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitised by DOMPurify -->
					{@html html}
				</div>
			{:else if streaming}
				<p class="flex items-center gap-2 text-sm text-stone-500" aria-live="polite">
					<span class="size-2 animate-pulse rounded-full bg-emerald-700"></span>
					{message.status ?? 'Mõtlen…'}
				</p>
			{/if}

			{#if message.stopped}
				<p class="mt-2 text-xs text-stone-500">Vastamine peatati.</p>
			{/if}
			{#if message.error}
				<p
					class="mt-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
					role="alert"
				>
					{message.error}
				</p>
				{#if onretry}
					<button
						type="button"
						onclick={onretry}
						class="mt-2 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm font-medium text-stone-700 hover:bg-stone-100"
					>
						Proovi uuesti
					</button>
				{/if}
			{/if}
			{#if message.sources?.length}
				<p class="mt-2 text-xs text-stone-500">
					<span class="font-medium">Allikad:</span>
					{formatSources(message.sources)}
				</p>
			{/if}
		</div>
	</div>
{/if}
