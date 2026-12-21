<script lang="ts">
	import type { Snippet } from 'svelte';
	import { getChat } from '#lib/context.js';
	import { GpsTracker } from '#lib/map/gps.svelte.js';
	import { MapSplit } from '#lib/map/split.svelte.js';
	import { MSG_TRACK_LOCKED } from '#lib/map/state.svelte.js';
	import ChatInput from './ChatInput.svelte';
	import LocateButton from './LocateButton.svelte';
	import MapPanel from './MapPanel.svelte';
	import MessageList from './MessageList.svelte';
	import ShowMapButton from './ShowMapButton.svelte';

	interface Props {
		/** The bar above the chat (title, sidebar toggle, "Uus vestlus"). */
		header?: Snippet;
	}

	let { header }: Props = $props();

	const chat = getChat();
	/** How wide the map is beside the chat; the user drags it. */
	const split = new MapSplit();
	/** The phone's position: "Kus ma olen?" now, the map's dot and GPS measuring later. */
	const gps = new GpsTracker();

	// Leaving the chat: let go of the position and the screen lock.
	$effect(() => () => gps.stop());

	const examples = [
		'Räägi katastriüksusest 21401:001:0123',
		'Millised eraldised on katastriüksusel 21401:001:0123?',
		'Mis on boniteet?'
	];

	/** Set when the user closes the map: the "Näita kaardil" button then takes the focus back. */
	let returnFocus = false;

	function closeMap() {
		if (chat.locked) return; // the panel's ✕ is disabled then
		returnFocus = true;
		chat.map.close();
	}

	/** Attachment for the "Näita kaardil" button, which appears again when the panel closes. */
	function focusAfterClose(button: HTMLElement) {
		if (returnFocus) button.focus();
		returnFocus = false;
	}
</script>

<!-- Chat on the left; the map panel, when open, on the right (full screen below `lg`). -->
<div class="@container flex h-full min-h-0" bind:clientWidth={split.rowWidth}>
	<section class="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-stone-50" aria-label="Vestlus">
		{@render header?.()}

		{#if chat.loading}
			<div class="flex min-h-0 flex-1 items-center justify-center" aria-live="polite">
				<p class="flex items-center gap-2 text-sm text-stone-500">
					<span class="size-1.5 animate-pulse rounded-full bg-spruce-800 motion-reduce:animate-none"
					></span>
					Laen vestlust…
				</p>
			</div>
		{:else if chat.messages.length === 0}
			<div class="flex min-h-0 flex-1 flex-col justify-center overflow-y-auto">
				<div class="mx-auto max-w-xl px-4 py-8 text-center">
					{#if chat.notice}
						<p
							role="status"
							class="mx-auto mb-6 w-fit rounded-full bg-amber-50 px-4 py-1.5 text-sm text-amber-900 ring-1 ring-amber-200"
						>
							{chat.notice}
						</p>
					{/if}
					<p class="text-lg text-stone-800">Tere! Vastan küsimustele Eesti metsanduse kohta.</p>
					<p class="mt-2 text-sm text-stone-500">
						Katastritunnuse järgi (nt 21401:001:0123) otsin katastriüksuse ja selle metsaeraldiste
						andmed ning näitan neid kaardil.
					</p>
					<ul class="mt-6 flex flex-wrap justify-center gap-2">
						{#each examples as example (example)}
							<li>
								<button
									type="button"
									onclick={() => chat.send(example)}
									disabled={chat.locked}
									title={chat.locked ? MSG_TRACK_LOCKED : undefined}
									class="rounded-full border border-stone-300 bg-white px-3.5 py-1.5 text-sm text-stone-700 hover:border-emerald-700 hover:text-emerald-900 disabled:cursor-not-allowed disabled:opacity-50"
								>
									{example}
								</button>
							</li>
						{/each}
					</ul>
				</div>
			</div>
		{:else}
			<MessageList
				messages={chat.messages}
				streaming={chat.streaming}
				map={chat.map}
				locked={chat.locked}
				onretry={chat.canRetry ? () => chat.retry() : undefined}
			/>
		{/if}

		<ChatInput
			streaming={chat.streaming}
			locked={chat.locked}
			onsend={(text) => chat.send(text)}
			onstop={() => chat.stop()}
		>
			{#snippet actions()}
				<LocateButton {gps} {chat} />
				<ShowMapButton
					map={chat.map}
					disabled={chat.locked}
					title={chat.locked ? MSG_TRACK_LOCKED : undefined}
					{@attach focusAfterClose}
				/>
			{/snippet}
		</ChatInput>
	</section>

	{#if chat.map.open}
		<MapPanel map={chat.map} {split} {gps} busy={chat.busy} onclose={closeMap} />
	{/if}
</div>
