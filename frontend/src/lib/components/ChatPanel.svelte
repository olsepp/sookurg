<script lang="ts">
	import { ChatStore } from '#lib/chat/store.svelte.js';
	import ChatInput from './ChatInput.svelte';
	import MessageList from './MessageList.svelte';

	const chat = new ChatStore();

	const examples = [
		'Mis on kasvukohatüüp?',
		'Mille poolest erinevad lageraie ja turberaie?',
		'Mida tähendab boniteet?'
	];
</script>

<section class="flex h-full min-h-0 flex-col bg-stone-50" aria-label="Vestlus">
	<header class="border-b border-stone-200 bg-white">
		<div class="mx-auto flex max-w-3xl items-center justify-between gap-4 px-4 py-3">
			<h1 class="text-lg font-semibold text-emerald-900">Sookurg</h1>
			<button
				type="button"
				onclick={() => chat.reset()}
				disabled={chat.messages.length === 0}
				class="rounded-lg px-3 py-1.5 text-sm text-stone-600 hover:bg-stone-100 disabled:invisible"
			>
				Uus vestlus
			</button>
		</div>
	</header>

	{#if chat.messages.length === 0}
		<div class="flex min-h-0 flex-1 flex-col justify-center overflow-y-auto">
			<div class="mx-auto max-w-xl px-4 py-8 text-center">
				<p class="text-lg text-stone-800">Tere! Vastan küsimustele Eesti metsanduse kohta.</p>
				<p class="mt-2 text-sm text-stone-500">
					Katastriüksuste ja metsaeraldiste andmete päringud tulevad peagi.
				</p>
				<ul class="mt-6 flex flex-wrap justify-center gap-2">
					{#each examples as example (example)}
						<li>
							<button
								type="button"
								onclick={() => chat.send(example)}
								class="rounded-full border border-stone-300 bg-white px-3.5 py-1.5 text-sm text-stone-700 hover:border-emerald-700 hover:text-emerald-900"
							>
								{example}
							</button>
						</li>
					{/each}
				</ul>
			</div>
		</div>
	{:else}
		<MessageList messages={chat.messages} streaming={chat.streaming} />
	{/if}

	<ChatInput
		streaming={chat.streaming}
		onsend={(text) => chat.send(text)}
		onstop={() => chat.stop()}
	/>
</section>
