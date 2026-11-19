<script lang="ts">
	interface Props {
		/** Read by screen readers, e.g. "Laen eraldisi…". */
		label: string;
	}

	let { label }: Props = $props();
</script>

<span class="inline-flex items-center text-emerald-700">
	<svg viewBox="0 0 16 16" fill="none" class="size-3.5 animate-spin" aria-hidden="true">
		<circle cx="8" cy="8" r="6" stroke="currentColor" stroke-opacity="0.2" stroke-width="2" />
		<path d="M14 8a6 6 0 0 0-6-6" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
	</svg>
	<span class="sr-only">{label}</span>
</span>
