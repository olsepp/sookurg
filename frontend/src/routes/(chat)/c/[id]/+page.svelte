<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { untrack } from 'svelte';
	import type { AuthStatus } from '#lib/auth/store.svelte.js';
	import { getAuth, getChat, getHistory } from '#lib/context.js';
	import { errorMessage } from '#lib/http.js';
	import { ApiError } from '#lib/http.js';
	import type { PageProps } from './$types';

	let { params }: PageProps = $props();

	const auth = getAuth();
	const chat = getChat();
	const history = getHistory();

	// The list may be a search result without this chat: then the chat's own title.
	const title = $derived(
		history.items.find((item) => item.id === params.id)?.title ??
			(chat.conversationId === params.id ? chat.title : null)
	);

	// Open the chat in the URL, once we know who is logged in. Only the ID and the auth status
	// are tracked: "Uus vestlus" resets the chat before leaving this page, and logging out
	// navigates by itself.
	$effect(() => {
		const id = params.id;
		const status = auth.status;
		untrack(() => show(id, status));
	});

	function show(id: string, status: AuthStatus) {
		if (status === 'unknown') return;
		if (status === 'unavailable') {
			chat.reset();
			chat.notice = 'Vestluste ajalugu pole hetkel saadaval.';
			void goto(resolve('/(chat)'), { replace: true });
		} else if (auth.user === null) {
			void goto(resolve('/login'), { replace: true });
		} else if (chat.conversationId !== id) {
			// Not when the chat was just created here: it already shows it.
			chat.open(id).catch((error: unknown) => {
				if (error instanceof ApiError && error.status === 401) {
					void goto(resolve('/login'), { replace: true });
				} else if (error instanceof ApiError && error.status === 404) {
					chat.notice = error.message;
					void goto(resolve('/(chat)'), { replace: true });
				} else {
					chat.notice = errorMessage(error);
				}
			});
		}
	}
</script>

<svelte:head>
	<title>{title ? `${title} · Sookurg` : 'Sookurg'}</title>
</svelte:head>
