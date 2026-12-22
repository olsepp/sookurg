<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { tick, untrack } from 'svelte';
	import { cubicOut } from 'svelte/easing';
	import { MediaQuery } from 'svelte/reactivity';
	import { fade, fly, slide, type TransitionConfig } from 'svelte/transition';
	import ChatHeader from '#lib/components/ChatHeader.svelte';
	import ChatPanel from '#lib/components/ChatPanel.svelte';
	import HistorySidebar from '#lib/components/HistorySidebar.svelte';
	import { getAuth, getChat, getHistory } from '#lib/context.js';
	import { MSG_UNAVAILABLE } from '#lib/auth/store.svelte.js';
	import type { LayoutProps } from './$types';

	// `/` and `/c/[id]` share this layout, so the chat (and the focus in its input) stays
	// mounted when a new chat gets its URL. The pages only open or reset the chat.
	let { children }: LayoutProps = $props();

	const auth = getAuth();
	const history = getHistory();
	const chat = getChat();

	// The chat needs a login: logged out, go to the login page. Nothing shows until we know
	// who is logged in. With the backend down (`unavailable`) the chat shows, with a notice.
	const allowed = $derived(auth.user !== null || auth.status === 'unavailable');
	$effect(() => {
		if (auth.status === 'ready' && auth.user === null) {
			void goto(resolve('/login'), { replace: true });
		}
	});
	$effect(() => {
		if (auth.status === 'unavailable') untrack(() => (chat.notice = MSG_UNAVAILABLE));
	});

	/** Side by side from `lg` (Tailwind's 64rem); a drawer over the chat below that. */
	const wide = new MediaQuery('min-width: 64rem');

	const COLLAPSED_KEY = 'sookurg.sidebarCollapsed';
	/** On `lg`: the user hid the column. Remembered across visits. */
	let collapsed = $state(readCollapsed());
	/** Below `lg`: the drawer is open. */
	let drawerOpen = $state(false);
	let toggleButton = $state<HTMLButtonElement>();

	const drawer = $derived(!wide.current);
	const sidebarShown = $derived(drawer ? drawerOpen : !collapsed);

	/** The header title: the list's (it follows renames), the chat's own, or "Uus vestlus". */
	const title = $derived(
		history.items.find((item) => item.id === chat.conversationId)?.title ??
			chat.title ??
			'Uus vestlus'
	);

	function readCollapsed(): boolean {
		try {
			return localStorage.getItem(COLLAPSED_KEY) === 'true';
		} catch {
			return false;
		}
	}

	async function toggleSidebar() {
		if (drawer) {
			drawerOpen = !drawerOpen;
			return;
		}
		collapsed = !collapsed;
		try {
			localStorage.setItem(COLLAPSED_KEY, String(collapsed));
		} catch {
			// Private mode or blocked storage: it just isn't remembered.
		}
		// The column's fold button and the header's toggle replace each other: keep the focus.
		await tick();
		(collapsed ? toggleButton : document.getElementById('history-sidebar-toggle'))?.focus();
	}

	/** Close the drawer; the focus goes back to the button that opened it. */
	async function closeDrawer(refocus = true) {
		if (!drawerOpen) return;
		drawerOpen = false;
		if (!refocus) return;
		await tick(); // the chat is `inert` until the DOM updates, and can't take the focus
		toggleButton?.focus();
	}

	// A track started recording: the app is locked to the map (spec 15 §7.4), so the sidebar
	// closes (a folded column isn't remembered: it comes back on the next visit).
	$effect(() => {
		if (!chat.locked) return;
		untrack(() => {
			if (drawer) drawerOpen = false;
			else collapsed = true;
		});
	});

	function newChat() {
		if (chat.locked) return;
		chat.reset();
		void closeDrawer(false);
		void goto(resolve('/(chat)'));
	}

	async function logout() {
		if (chat.locked) return;
		void closeDrawer(false);
		await auth.logout();
		history.reset();
		chat.reset();
		void goto(resolve('/login'));
	}

	function currentDeleted() {
		if (chat.locked) return;
		chat.reset();
		void goto(resolve('/(chat)'));
	}

	function onkeydown(event: KeyboardEvent) {
		if (event.key === 'Escape' && drawer && drawerOpen && !event.defaultPrevented) {
			void closeDrawer();
		}
	}

	/** Attachment: move the focus into the drawer when it opens. */
	function focusDrawer(node: HTMLElement) {
		if (drawer) node.focus();
	}

	/** A drawer slides in from the left; the column folds sideways. */
	function sidebarTransition(node: HTMLElement): TransitionConfig {
		if (matchMedia('(prefers-reduced-motion: reduce)').matches) return { duration: 0 };
		if (!drawer) return slide(node, { axis: 'x', duration: 220, easing: cubicOut });
		return fly(node, { x: -node.offsetWidth, opacity: 1, duration: 240, easing: cubicOut });
	}

	function backdropTransition(node: HTMLElement): TransitionConfig {
		if (matchMedia('(prefers-reduced-motion: reduce)').matches) return { duration: 0 };
		return fade(node, { duration: 200 });
	}
</script>

<svelte:window {onkeydown} />

{#if allowed}
	<div class="flex h-dvh min-h-0">
		{#if sidebarShown}
			{#if drawer}
				<!-- Keyboard users close the drawer with Escape or its close button. -->
				<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
				<div
					transition:backdropTransition
					onclick={() => closeDrawer()}
					class="fixed inset-0 z-30 bg-stone-950/40"
				></div>
			{/if}
			<aside
				id="history-sidebar"
				{@attach focusDrawer}
				transition:sidebarTransition
				tabindex="-1"
				role={drawer ? 'dialog' : undefined}
				aria-modal={drawer ? 'true' : undefined}
				aria-label="Vestlused"
				class={[
					'outline-none',
					drawer
						? 'fixed inset-y-0 left-0 z-40 w-[min(18rem,85vw)] shadow-2xl'
						: 'w-72 shrink-0 overflow-hidden border-r border-stone-200'
				]}
			>
				<!-- At its final width from the start, so the column's text doesn't reflow as it folds. -->
				<div class="h-full w-[min(18rem,85vw)] lg:w-72">
					<HistorySidebar
						{history}
						user={auth.user}
						status={auth.status}
						currentId={chat.conversationId}
						locked={chat.locked}
						onnewchat={newChat}
						onselect={() => closeDrawer(false)}
						onlogout={logout}
						oncurrentdeleted={currentDeleted}
						{drawer}
						onclose={drawer ? () => closeDrawer() : toggleSidebar}
					/>
				</div>
			</aside>
		{/if}

		<!-- While the drawer is open, the chat behind it can't be reached. -->
		<div class="flex min-h-0 min-w-0 flex-1" inert={drawer && drawerOpen}>
			<div class="h-full min-w-0 flex-1">
				<ChatPanel>
					{#snippet header()}
						<ChatHeader
							bind:toggleButton
							{title}
							{sidebarShown}
							showToggle={drawer || !sidebarShown}
							ontogglesidebar={toggleSidebar}
							onnewchat={newChat}
							locked={chat.locked}
							canStartNew={chat.messages.length > 0 || chat.conversationId !== null}
							showNewChat={drawer || !sidebarShown}
						/>
					{/snippet}
				</ChatPanel>
			</div>
		</div>
	</div>
{/if}

{@render children()}
