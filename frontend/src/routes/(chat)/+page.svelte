<script lang="ts">
	import { onMount } from 'svelte';
	import { getChat } from '#lib/context.js';

	const chat = getChat();

	// A new chat. Coming here from a saved one ("Uus vestlus", or the back button), start
	// empty; a new chat in progress (no ID yet) stays.
	onMount(() => {
		if (chat.conversationId !== null) chat.reset();
	});
</script>

<svelte:head>
	<title>Sookurg</title>
</svelte:head>
