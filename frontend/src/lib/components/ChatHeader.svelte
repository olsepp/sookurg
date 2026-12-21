<script lang="ts">
	import { resolve } from '$app/paths';
	import { MSG_TRACK_LOCKED } from '#lib/map/state.svelte.js';
	import SidebarIcon from './SidebarIcon.svelte';

	interface Props {
		/** The conversation's title, or "Uus vestlus" for an empty chat. */
		title: string;
		/** The sidebar (column or drawer) is showing. */
		sidebarShown: boolean;
		/** False while the sidebar column has its own fold button (on `lg`, shown). */
		showToggle: boolean;
		ontogglesidebar: () => void;
		/** "Uus vestlus"; hidden while there is nothing to leave. */
		onnewchat: () => void;
		canStartNew: boolean;
		/** False while the sidebar shows its own "Uus vestlus". */
		showNewChat: boolean;
		/** Logged out: a "Logi sisse" link on narrow screens (the sidebar has one on `lg`). */
		showLogin: boolean;
		/** The toggle button, so the drawer can give it the focus back when it closes. */
		toggleButton?: HTMLButtonElement;
		/** A track records (spec 15 §7.4): every control here is disabled. */
		locked?: boolean;
	}

	let {
		title,
		sidebarShown,
		showToggle,
		ontogglesidebar,
		onnewchat,
		canStartNew,
		showNewChat,
		showLogin,
		toggleButton = $bindable(),
		locked = false
	}: Props = $props();

	const toggleLabel = $derived(sidebarShown ? 'Peida vestlused' : 'Näita vestlusi');

	const iconButton =
		'grid size-9 shrink-0 place-items-center rounded-lg text-stone-500 hover:bg-stone-200/70 hover:text-stone-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 disabled:cursor-not-allowed disabled:text-stone-300 disabled:hover:bg-transparent';
</script>

<!-- Same surface as the chat; a hairline below, in line with the sidebar's. -->
<header class="flex h-15 shrink-0 items-center gap-1.5 border-b border-stone-200 bg-stone-50 px-3">
	{#if showToggle}
		<button
			bind:this={toggleButton}
			type="button"
			onclick={ontogglesidebar}
			aria-label={toggleLabel}
			aria-expanded={sidebarShown}
			aria-controls="history-sidebar"
			disabled={locked}
			title={locked ? MSG_TRACK_LOCKED : toggleLabel}
			class={iconButton}
		>
			<SidebarIcon open={sidebarShown} />
		</button>
	{/if}

	<h1 class="min-w-0 flex-1 truncate px-1.5 text-base font-semibold text-stone-800" {title}>
		{title}
	</h1>

	{#if showNewChat}
		<button
			type="button"
			onclick={onnewchat}
			disabled={!canStartNew || locked}
			aria-label="Uus vestlus"
			title={locked ? MSG_TRACK_LOCKED : 'Uus vestlus'}
			class={[iconButton, !canStartNew && 'disabled:invisible']}
		>
			<svg
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="1.8"
				stroke-linecap="round"
				stroke-linejoin="round"
				class="size-5"
				aria-hidden="true"
			>
				<path d="M11 4.5H6.5a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V13" />
				<path d="M17.4 3.6a2 2 0 0 1 3 3L12 15l-3.5 1 1-3.5 7.9-8.9Z" />
			</svg>
		</button>
	{/if}
	{#if showLogin}
		<a
			href={locked ? undefined : resolve('/login')}
			aria-disabled={locked || undefined}
			title={locked ? MSG_TRACK_LOCKED : undefined}
			class="ml-1 shrink-0 rounded-full px-3 py-1.5 text-sm font-semibold text-spruce-900 ring-1 ring-stone-300 hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 aria-disabled:cursor-not-allowed aria-disabled:text-stone-400 aria-disabled:hover:bg-transparent lg:hidden"
		>
			Logi sisse
		</a>
	{/if}
</header>
