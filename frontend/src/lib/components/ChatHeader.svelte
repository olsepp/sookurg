<script lang="ts">
	import { resolve } from '$app/paths';
	import Crane from './Crane.svelte';

	interface Props {
		/** The sidebar (column or drawer) is showing. */
		sidebarShown: boolean;
		ontogglesidebar: () => void;
		/** "Uus vestlus"; hidden while there is nothing to leave. */
		onnewchat: () => void;
		canStartNew: boolean;
		/** Logged out: a "Logi sisse" link on narrow screens (the sidebar has one on `lg`). */
		showLogin: boolean;
		/** The toggle button, so the drawer can give it the focus back when it closes. */
		toggleButton?: HTMLButtonElement;
	}

	let {
		sidebarShown,
		ontogglesidebar,
		onnewchat,
		canStartNew,
		showLogin,
		toggleButton = $bindable()
	}: Props = $props();

	const toggleLabel = $derived(sidebarShown ? 'Peida vestlused' : 'Näita vestlusi');
</script>

<header class="border-b border-spruce-950 bg-spruce-900 text-white">
	<div class="mx-auto flex h-15 max-w-3xl items-center justify-between gap-3 px-4">
		<div class="flex min-w-0 items-center gap-2.5">
			<button
				bind:this={toggleButton}
				type="button"
				onclick={ontogglesidebar}
				aria-label={toggleLabel}
				aria-expanded={sidebarShown}
				aria-controls="history-sidebar"
				title={toggleLabel}
				class="-ml-1.5 grid size-9 shrink-0 place-items-center rounded-lg text-lichen-100 hover:bg-spruce-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lichen-200"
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
					<rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
					<path d="M9.5 4.5v15" />
					{#if sidebarShown}
						<path d="m15.5 10-2 2 2 2" />
					{:else}
						<path d="m13.5 10 2 2-2 2" />
					{/if}
				</svg>
			</button>
			<span class="grid size-9 shrink-0 place-items-center rounded-lg bg-lichen-200">
				<Crane part="head" cell={4} />
			</span>
			<h1 class="text-xl leading-tight font-semibold tracking-tight">Sookurg</h1>
		</div>
		<div class="flex shrink-0 items-center gap-2">
			<button
				type="button"
				onclick={onnewchat}
				disabled={!canStartNew}
				class="flex shrink-0 items-center gap-1.5 rounded-full bg-lichen-200 px-4 py-1.5 text-sm font-semibold text-spruce-900 hover:bg-lichen-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lichen-200 disabled:invisible"
			>
				<svg
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2.4"
					stroke-linecap="round"
					class="size-4"
					aria-hidden="true"
				>
					<path d="M12 5v14M5 12h14" />
				</svg>
				Uus vestlus
			</button>
			{#if showLogin}
				<a
					href={resolve('/login')}
					class="rounded-full px-3 py-1.5 text-sm font-semibold text-lichen-100 ring-1 ring-lichen-200/40 hover:bg-spruce-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lichen-200 lg:hidden"
				>
					Logi sisse
				</a>
			{/if}
		</div>
	</div>
</header>
