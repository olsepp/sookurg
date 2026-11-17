<script lang="ts">
	interface Props {
		/** The sidebar is showing: the arrow points the way it would fold. */
		open: boolean;
	}

	let { open }: Props = $props();
</script>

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
	<rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
	<path d="M9.5 4.5v15" />
	{#if open}
		<path d="m15.5 10-2 2 2 2" />
	{:else}
		<path d="m13.5 10 2 2-2 2" />
	{/if}
</svg>
