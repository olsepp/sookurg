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

<AuthForm mode="login" onsubmit={(email, password) => auth.login(email, password)}>
	{#snippet footer()}
		<p>
			Kontot veel pole?
			<a href={resolve('/register')} class="font-medium text-emerald-800 hover:underline"
				>Loo konto</a
			>
		</p>
		<a href={resolve('/(chat)')} class="text-stone-500 hover:text-stone-800 hover:underline"
			>Tagasi vestlusesse</a
		>
	{/snippet}
</AuthForm>
