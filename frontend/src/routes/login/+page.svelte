<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import AuthForm from '#lib/components/AuthForm.svelte';
	import { getAuth } from '#lib/context.js';

	const auth = getAuth();

	// Logged in (already, or just now): back to the chat.
	$effect(() => {
		if (auth.user) void goto(resolve('/(chat)'), { replace: true });
	});
</script>

<svelte:head>
	<title>Logi sisse · Sookurg</title>
</svelte:head>

<AuthForm onsubmit={(email, password) => auth.login(email, password)} />
