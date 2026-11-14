<script lang="ts">
	import { renderMarkdown } from '#lib/chat/markdown.js';
	import { formatSources, type DisplayMessage } from '#lib/chat/store.svelte.js';

	interface Props {
		message: DisplayMessage;
		/** True while this message is the answer currently streaming in. */
		streaming?: boolean;
	}

	let { message, streaming = false }: Props = $props();

	const html = $derived(message.role === 'assistant' ? renderMarkdown(message.content) : '');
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
				<div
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
