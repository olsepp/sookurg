<script lang="ts">
	import { SvelteSet } from 'svelte/reactivity';
	import { renderMarkdown } from '#lib/chat/markdown.js';
	import { formatSources, type DisplayMessage } from '#lib/chat/store.svelte.js';
	import { enhanceTables, tableAction } from '#lib/chat/tables.js';
	import { MSG_TRACK_LOCKED, type MapState } from '#lib/map/state.svelte.js';

	interface Props {
		message: DisplayMessage;
		/** True while this message is the answer currently streaming in. */
		streaming?: boolean;
		/** The conversation's map: stand names in this answer's tables link to it. */
		map?: MapState;
		/** Set when this answer failed and can be asked again ("Proovi uuesti"). */
		onretry?: () => void;
		/**
		 * A track records (spec 15 §7.4): "Proovi uuesti" and a map note are disabled. Stand
		 * links stay: they never switch the map.
		 */
		locked?: boolean;
	}

	let { message, streaming = false, map, onretry, locked = false }: Props = $props();

	const html = $derived(message.role === 'assistant' ? renderMarkdown(message.content) : '');

	/**
	 * Stand names that may become links: only while the map shows the stands of the unit or
	 * property this answer listed. Elsewhere the links turn back into text, so a click never
	 * points at a stand of the wrong unit.
	 */
	const standNames = $derived(
		map && message.standsScope && map.scope === message.standsScope && map.stands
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
		if (action?.type === 'stand') map?.focusStand(action.name, action.cadastralId);
		else if (action?.type === 'toggle') {
			if (expanded.has(action.index)) expanded.delete(action.index);
			else expanded.add(action.index);
		}
	}
</script>

{#snippet sourcesLine()}
	{#if message.sources?.length}
		<p class="mt-3 flex gap-1.5 text-xs leading-relaxed text-stone-500">
			<svg
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="1.8"
				stroke-linecap="round"
				stroke-linejoin="round"
				class="mt-0.5 size-3.5 shrink-0"
				aria-hidden="true"
			>
				<ellipse cx="12" cy="6" rx="7" ry="2.5" />
				<path d="M5 6v12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5V6M5 12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5" />
			</svg>
			<span
				><span class="font-medium text-stone-600">Allikad:</span>
				{formatSources(message.sources)}</span
			>
		</p>
	{/if}
{/snippet}

{#if message.role === 'map'}
	<!-- A map note (spec 15 §5.4): the user opened a unit or property on the map. -->
	<div class="flex justify-start">
		<div class="min-w-0">
			<button
				type="button"
				onclick={() => map?.show()}
				disabled={locked}
				title={locked ? MSG_TRACK_LOCKED : 'Näita kaarti'}
				class="flex items-center gap-1.5 rounded-md text-left text-sm text-stone-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-spruce-800 enabled:hover:text-spruce-800 disabled:cursor-not-allowed"
			>
				<svg
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="1.8"
					stroke-linecap="round"
					stroke-linejoin="round"
					class="size-4 shrink-0"
					aria-hidden="true"
				>
					<path d="M9 4 3 6.5v13.5L9 17.5l6 2.5 6-2.5V4l-6 2.5L9 4ZM9 4v13.5M15 6.5V20" />
				</svg>
				{message.content}
			</button>
			{@render sourcesLine()}
		</div>
	</div>
{:else if message.role === 'user'}
	<div class="flex justify-end">
		<p
			class="max-w-[85%] rounded-2xl rounded-br-md bg-spruce-800 px-4 py-2.5 leading-relaxed whitespace-pre-wrap text-white shadow-[0_1px_2px_rgb(16_40_30/0.18)]"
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
					class="prose max-w-none prose-stone prose-p:leading-relaxed prose-a:text-emerald-800 prose-strong:text-stone-900 prose-table:my-0 prose-table:text-sm prose-thead:border-stone-200 prose-tr:border-stone-100 prose-th:bg-stone-50 prose-th:px-3 prose-th:py-2 prose-th:font-medium prose-th:whitespace-nowrap prose-th:text-stone-600 prose-td:px-3 prose-td:py-2 prose-td:whitespace-nowrap"
				>
					<!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitised by DOMPurify -->
					{@html html}
				</div>
			{:else if streaming}
				<p class="flex items-center gap-2 text-sm text-stone-500" aria-live="polite">
					<span class="size-1.5 animate-pulse rounded-full bg-spruce-800"></span>
					{message.status ?? 'Mõtlen…'}
				</p>
			{/if}

			{#if message.stopped}
				<p class="mt-3 text-xs text-stone-500 italic">Vastamine peatati.</p>
			{/if}
			{#if message.error}
				<div
					class="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800"
				>
					<svg
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						class="size-4 shrink-0"
						aria-hidden="true"
					>
						<circle cx="12" cy="12" r="9" />
						<path d="M12 7.5v5.5M12 16.5h.01" />
					</svg>
					<p class="min-w-0 flex-1" role="alert">{message.error}</p>
					{#if onretry}
						<button
							type="button"
							onclick={onretry}
							disabled={locked}
							title={locked ? MSG_TRACK_LOCKED : undefined}
							class="flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 py-1 font-medium text-red-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-700 enabled:hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-50"
						>
							<svg
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								stroke-linecap="round"
								stroke-linejoin="round"
								class="size-3.5"
								aria-hidden="true"
							>
								<path
									d="M4 12a8 8 0 0 1 13.7-5.6L20 8.5M20 4v4.5h-4.5M20 12a8 8 0 0 1-13.7 5.6L4 15.5M4 20v-4.5h4.5"
								/>
							</svg>
							Proovi uuesti
						</button>
					{/if}
				</div>
			{/if}
			{@render sourcesLine()}
		</div>
	</div>
{/if}
