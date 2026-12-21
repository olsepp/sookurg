<script lang="ts">
	import './layout.css';
	import { beforeNavigate, goto } from '$app/navigation';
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

	// One of each for the whole app, so they survive navigation between pages. While a track
	// records, the chat is locked to the map (spec 15 §7.4): logout, rename and delete refuse.
	const locked = () => chat.locked;
	const auth = setAuth(new AuthStore(undefined, { locked }));
	const history = setHistory(new HistoryStore(undefined, { locked }));
	const chat = setChat(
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

	// Locked: no navigation away from the chat (links, the back button). For a reload or
	// closing the tab (`leave`), cancelling makes the browser ask first (`beforeunload`).
	beforeNavigate((navigation) => {
		if (chat.locked) navigation.cancel();
	});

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
