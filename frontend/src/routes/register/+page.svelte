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
	<title>Loo konto · Sookurg</title>
</svelte:head>

<AuthForm mode="register" onsubmit={(email, password) => auth.register(email, password)}>
	{#snippet footer()}
		<p>
			Konto on juba olemas?
			<a href={resolve('/login')} class="font-medium text-emerald-800 hover:underline">Logi sisse</a
			>
		</p>
		<a href={resolve('/(chat)')} class="text-stone-500 hover:text-stone-800 hover:underline"
			>Tagasi vestlusesse</a
		>
	{/snippet}
</AuthForm>
