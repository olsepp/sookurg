<script lang="ts">
	import './layout.css';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { onMount, untrack } from 'svelte';
	import favicon from '#lib/assets/favicon.svg';
	import { AuthStore } from '#lib/auth/store.svelte.js';
	import { ChatStore } from '#lib/chat/store.svelte.js';
	import { setAuth, setChat, setHistory } from '#lib/context.js';
	import { HistoryStore } from '#lib/history/store.svelte.js';
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();

	// One of each for the whole app, so they survive navigation between pages.
	const auth = setAuth(new AuthStore());
	const history = setHistory(new HistoryStore());
	setChat(
		new ChatStore({
			saving: () => auth.user !== null,
			onConversation: (update) => {
				history.upsert(update);
				// A new chat got its ID: give it its URL without a reload. Only from `/`, so
				// later turns (already at /c/<id>) and other pages are left alone. `reset: false`
				// keeps the focus in the input and the scroll position while the answer streams.
				if (page.route.id === '/(chat)') {
					void goto(resolve('/(chat)/c/[id]', { id: update.id }), { replace: true, reset: false });
				}
			}
		})
	);

	onMount(() => void auth.init());

	// The chat list follows who is logged in: loaded at startup and on login, emptied on
	// logout. Untracked, so typing in the search box doesn't re-run this.
	$effect(() => {
		const userId = auth.user?.id;
		untrack(() => (userId ? void history.refresh() : history.reset()));
	});
</script>

<svelte:head>
	<link rel="icon" href={favicon} />
</svelte:head>

{@render children()}
