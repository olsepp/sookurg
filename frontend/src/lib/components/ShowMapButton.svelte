<script lang="ts">
	import type { HTMLButtonAttributes } from 'svelte/elements';
	import type { MapState } from '#lib/map/state.svelte.js';

	interface Props extends HTMLButtonAttributes {
		map: MapState;
	}

	/** `rest` goes on the button, so the parent can attach to it (e.g. to give it focus). */
	let { map, ...rest }: Props = $props();
</script>

<!-- Only while there is something to show and the panel is closed. -->
{#if map.hasContent && !map.open}
	<button
		type="button"
		onclick={() => map.show()}
		class="relative flex h-10 shrink-0 items-center gap-2 rounded-xl px-3 text-sm font-medium text-stone-600 hover:bg-stone-100 hover:text-emerald-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
		{...rest}
	>
		<svg
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="1.8"
			stroke-linecap="round"
			stroke-linejoin="round"
			class="size-5"
			aria-hidden="true"
		>
			<path d="M9 4 3 6.5V20l6-2.5 6 2.5 6-2.5V4l-6 2.5L9 4Z" />
			<path d="M9 4v13.5M15 6.5V20" />
		</svg>
		<!-- On narrow screens the icon alone, so the message box keeps its room. -->
		<span class="sr-only sm:not-sr-only">Näita kaardil</span>
		{#if map.unseen}
			<span
				class="absolute -top-1 -right-1 size-3 rounded-full bg-emerald-600 ring-2 ring-white"
				aria-hidden="true"
			></span>
			<span class="sr-only">(kaart on uuenenud)</span>
		{/if}
	</button>
{/if}
