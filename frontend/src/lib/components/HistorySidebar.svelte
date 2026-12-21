<script lang="ts">
	import { resolve } from '$app/paths';
	import { tick } from 'svelte';
	import type { User } from '#lib/auth/api.js';
	import type { AuthStatus } from '#lib/auth/store.svelte.js';
	import type { ConversationSummary } from '#lib/history/api.js';
	import { groupByDate } from '#lib/history/groups.js';
	import type { HistoryStore } from '#lib/history/store.svelte.js';
	import { MSG_TRACK_LOCKED } from '#lib/map/state.svelte.js';
	import Crane from './Crane.svelte';
	import SidebarIcon from './SidebarIcon.svelte';

	interface Props {
		history: HistoryStore;
		user: User | null;
		status: AuthStatus;
		/** The chat shown now, marked in the list. */
		currentId: string | null;
		onnewchat: () => void;
		/** A chat was chosen from the list (the drawer closes). */
		onselect?: () => void;
		onlogout: () => void;
		/** The chat shown now was deleted (on its own, or with all the others). */
		oncurrentdeleted: () => void;
		/** The button in the title bar: folds the column, or closes the drawer. */
		onclose?: () => void;
		/** Shown as a drawer over the chat (below `lg`), not as a column. */
		drawer?: boolean;
		/** "Now" for the date groups (tests). */
		now?: number;
		/**
		 * A track records (spec 15 §7.4): every link and action is disabled (the layout also
		 * closes the sidebar).
		 */
		locked?: boolean;
	}

	let {
		history,
		user,
		status,
		currentId,
		onnewchat,
		onselect,
		onlogout,
		oncurrentdeleted,
		onclose,
		drawer = false,
		now = Date.now(),
		locked = false
	}: Props = $props();

	/** The title of a disabled control while locked. */
	const lockedTitle = $derived(locked ? MSG_TRACK_LOCKED : undefined);

	const groups = $derived(groupByDate(history.items, now));

	/** The row being renamed, or asking "Kustuta?". At most one at a time. */
	let editingId = $state<string | null>(null);
	let confirmingId = $state<string | null>(null);
	let dialog = $state<HTMLDialogElement>();

	function rowLinkId(id: string) {
		return `conversation-link-${id}`;
	}

	/** Back to the row's link after renaming or the delete question, for the keyboard. */
	async function focusRow(id: string) {
		await tick();
		document.getElementById(rowLinkId(id))?.focus();
	}

	function startRename(id: string) {
		confirmingId = null;
		editingId = id;
	}

	/** Enter or leaving the field saves; an empty or unchanged title changes nothing. */
	function finishRename(item: ConversationSummary, value: string, refocus: boolean) {
		if (editingId !== item.id) return; // already finished (Escape, or Enter then blur)
		editingId = null;
		if (value.trim()) void history.rename(item.id, value);
		if (refocus) void focusRow(item.id);
	}

	function cancelRename(id: string) {
		editingId = null;
		void focusRow(id);
	}

	function onRenameKeydown(event: KeyboardEvent, item: ConversationSummary) {
		if (event.key === 'Enter' && !event.isComposing) {
			event.preventDefault();
			finishRename(item, (event.currentTarget as HTMLInputElement).value, true);
		} else if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation(); // don't close the drawer too
			cancelRename(item.id);
		}
	}

	function startDelete(id: string) {
		editingId = null;
		confirmingId = id;
	}

	async function confirmDelete(id: string) {
		confirmingId = null;
		if ((await history.remove(id)) && id === currentId) oncurrentdeleted();
	}

	function cancelDelete(id: string) {
		confirmingId = null;
		void focusRow(id);
	}

	async function deleteAll() {
		dialog?.close();
		const hadCurrent = currentId !== null;
		if ((await history.clear()) && hadCurrent) oncurrentdeleted();
	}

	/** Attachment: put the cursor in the rename field with the title selected. */
	function selectAll(input: HTMLInputElement) {
		input.focus();
		input.select();
	}

	/** Attachment: focus the safe answer of the delete question. */
	function focusOnShow(button: HTMLButtonElement) {
		button.focus();
	}

	const iconButton =
		'grid size-7 place-items-center rounded-md text-stone-500 hover:bg-stone-200 hover:text-stone-900 focus-visible:outline-2 focus-visible:outline-emerald-700 disabled:cursor-not-allowed disabled:opacity-50';
</script>

<div class="flex h-full min-h-0 flex-col bg-stone-100 text-stone-800">
	<!-- Same surface as the sidebar; its hairline lines up with the chat header's. -->
	<div class="flex h-15 shrink-0 items-center justify-between gap-2 border-b border-stone-200 px-3">
		<div class="flex min-w-0 items-center gap-2.5 px-1">
			<span class="grid size-9 shrink-0 place-items-center rounded-lg bg-lichen-200">
				<Crane part="head" cell={4} />
			</span>
			<span class="text-lg leading-tight font-semibold tracking-tight text-spruce-900">Sookurg</span
			>
		</div>
		{#if onclose}
			<button
				id="history-sidebar-toggle"
				type="button"
				onclick={onclose}
				aria-label={drawer ? 'Sulge' : 'Peida vestlused'}
				title={drawer ? 'Sulge' : 'Peida vestlused'}
				class="grid size-9 shrink-0 place-items-center rounded-lg text-stone-500 hover:bg-stone-200/70 hover:text-stone-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
			>
				{#if drawer}
					<svg
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						class="size-5"
						aria-hidden="true"
					>
						<path d="M6 6l12 12M18 6 6 18" />
					</svg>
				{:else}
					<SidebarIcon open />
				{/if}
			</button>
		{/if}
	</div>

	{#if status === 'unavailable'}
		<p class="px-4 py-5 text-sm text-stone-600">Vestluste ajalugu pole hetkel saadaval.</p>
	{:else if status === 'ready' && user === null}
		<div class="flex flex-col gap-4 px-4 py-5">
			<p class="text-sm leading-relaxed text-stone-600">
				Logi sisse, et vestlused salvestuksid ja saaksid nende juurde hiljem tagasi tulla.
			</p>
			<div class="flex flex-col gap-2">
				<a
					href={locked ? undefined : resolve('/login')}
					aria-disabled={locked || undefined}
					title={lockedTitle}
					class="rounded-full bg-spruce-900 px-4 py-2 text-center text-sm font-semibold text-white hover:bg-spruce-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
				>
					Logi sisse
				</a>
				<a
					href={locked ? undefined : resolve('/register')}
					aria-disabled={locked || undefined}
					title={lockedTitle}
					class="rounded-full border border-stone-300 bg-white px-4 py-2 text-center text-sm font-semibold text-spruce-900 hover:border-emerald-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
				>
					Loo konto
				</a>
			</div>
		</div>
	{:else if user !== null}
		<div class="flex shrink-0 flex-col gap-2.5 px-3 pt-3 pb-2">
			<button
				type="button"
				onclick={onnewchat}
				disabled={locked}
				title={lockedTitle}
				class="flex items-center justify-center gap-1.5 rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm font-semibold text-spruce-900 hover:border-emerald-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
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
			<div class="relative">
				<label for="history-search" class="sr-only">Otsi vestlustest</label>
				<svg
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-stone-400"
					aria-hidden="true"
				>
					<circle cx="11" cy="11" r="6.5" />
					<path d="m16 16 4 4" />
				</svg>
				<input
					id="history-search"
					type="search"
					placeholder="Otsi vestlustest…"
					value={history.query}
					oninput={(event) => history.setQuery(event.currentTarget.value)}
					maxlength={200}
					disabled={locked}
					title={lockedTitle}
					class="w-full rounded-xl border-stone-300 bg-white py-2 pr-3 pl-9 text-sm placeholder:text-stone-400 focus:border-emerald-700 focus:ring-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
				/>
			</div>
		</div>

		<nav aria-label="Salvestatud vestlused" class="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
			{#if history.actionError}
				<p role="alert" class="mx-1 mb-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800">
					{history.actionError}
				</p>
			{/if}

			{#if history.status === 'error'}
				<div class="mx-1 mt-2 flex items-center justify-between gap-2 text-sm text-red-800">
					<p>{history.error}</p>
					<button
						type="button"
						onclick={() => history.refresh()}
						class="shrink-0 rounded-lg border border-red-200 bg-white px-2.5 py-1 text-xs font-medium hover:bg-red-50"
					>
						Proovi uuesti
					</button>
				</div>
			{:else if history.status === 'loading' && history.items.length === 0}
				<ul class="mt-2 flex flex-col gap-2 px-1" aria-label="Laen vestlusi…" aria-busy="true">
					{#each [0.8, 0.6, 0.7] as width, i (i)}
						<li
							class="h-8 animate-pulse rounded-lg bg-stone-200 motion-reduce:animate-none"
							style:width="{width * 100}%"
						></li>
					{/each}
				</ul>
			{:else if history.items.length === 0}
				<p class="mx-1 mt-2 px-2 text-sm text-stone-500">
					{history.listedQuery ? 'Ühtegi vestlust ei leitud.' : 'Salvestatud vestlusi veel pole.'}
				</p>
			{:else}
				{#each groups as group (group.label)}
					<section class="mt-3 first:mt-1" aria-labelledby="history-group-{group.label}">
						<h3
							id="history-group-{group.label}"
							class="px-3 pb-1 text-xs font-medium tracking-wide text-stone-500"
						>
							{group.label}
						</h3>
						<ul class="flex flex-col gap-0.5">
							{#each group.items as item (item.id)}
								{@const current = item.id === currentId}
								<li class="group relative">
									{#if editingId === item.id}
										<input
											{@attach selectAll}
											type="text"
											aria-label="Vestluse uus nimi"
											value={item.title}
											maxlength={100}
											onkeydown={(event) => onRenameKeydown(event, item)}
											onblur={(event) => finishRename(item, event.currentTarget.value, false)}
											class="w-full rounded-lg border-emerald-700 bg-white px-3 py-1.5 text-sm ring-1 ring-emerald-700 focus:border-emerald-700 focus:ring-emerald-700"
										/>
									{:else if confirmingId === item.id}
										<div
											class="flex items-center gap-2 rounded-lg bg-red-50 px-3 py-1.5 text-sm text-red-900"
										>
											<span class="min-w-0 flex-1 truncate">Kustuta?</span>
											<button
												type="button"
												onclick={() => confirmDelete(item.id)}
												class="rounded-md bg-red-700 px-2.5 py-0.5 text-xs font-semibold text-white hover:bg-red-800 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-red-700"
											>
												Jah
											</button>
											<button
												{@attach focusOnShow}
												type="button"
												onclick={() => cancelDelete(item.id)}
												class="rounded-md border border-stone-300 bg-white px-2.5 py-0.5 text-xs font-semibold text-stone-700 hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-emerald-700"
											>
												Ei
											</button>
										</div>
									{:else}
										<a
											id={rowLinkId(item.id)}
											href={locked ? undefined : resolve('/(chat)/c/[id]', { id: item.id })}
											onclick={locked ? undefined : onselect}
											aria-current={current ? 'page' : undefined}
											aria-disabled={locked || undefined}
											title={locked ? MSG_TRACK_LOCKED : item.title}
											class={[
												'block truncate rounded-lg py-2 pr-3 pl-3 text-sm group-focus-within:pr-16 group-hover:pr-16 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-emerald-700 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 pointer-coarse:pr-16',
												current
													? 'bg-lichen-100 font-medium text-spruce-900'
													: 'text-stone-700 hover:bg-stone-200/70'
											]}
										>
											{item.title}
										</a>
										<div
											class="absolute inset-y-0 right-1 flex items-center gap-0.5 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
										>
											<button
												type="button"
												onclick={() => startRename(item.id)}
												disabled={locked}
												aria-label="Nimeta ümber"
												title={locked ? MSG_TRACK_LOCKED : 'Nimeta ümber'}
												class={iconButton}
											>
												<svg
													viewBox="0 0 24 24"
													fill="none"
													stroke="currentColor"
													stroke-width="1.8"
													stroke-linecap="round"
													stroke-linejoin="round"
													class="size-4"
													aria-hidden="true"
												>
													<path d="M4 20h4L19 9l-4-4L4 16v4ZM13.5 6.5l4 4" />
												</svg>
											</button>
											<button
												type="button"
												onclick={() => startDelete(item.id)}
												disabled={locked}
												aria-label="Kustuta"
												title={locked ? MSG_TRACK_LOCKED : 'Kustuta'}
												class={iconButton}
											>
												<svg
													viewBox="0 0 24 24"
													fill="none"
													stroke="currentColor"
													stroke-width="1.8"
													stroke-linecap="round"
													stroke-linejoin="round"
													class="size-4"
													aria-hidden="true"
												>
													<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5M10 11v5M14 11v5" />
												</svg>
											</button>
										</div>
									{/if}
								</li>
							{/each}
						</ul>
					</section>
				{/each}
			{/if}
		</nav>

		<div class="flex shrink-0 flex-col gap-1 border-t border-stone-200 px-3 py-3 text-sm">
			<p class="truncate px-1 pb-1 text-xs text-stone-500" title={user.email}>{user.email}</p>
			<button
				type="button"
				onclick={() => dialog?.showModal()}
				disabled={locked}
				title={lockedTitle}
				class="rounded-lg px-2 py-1.5 text-left text-red-800 hover:bg-red-50 focus-visible:outline-2 focus-visible:outline-red-700 disabled:cursor-not-allowed disabled:opacity-50"
			>
				Kustuta kõik vestlused
			</button>
			<button
				type="button"
				onclick={onlogout}
				disabled={locked}
				title={lockedTitle}
				class="rounded-lg px-2 py-1.5 text-left text-stone-700 hover:bg-stone-200/70 focus-visible:outline-2 focus-visible:outline-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
			>
				Logi välja
			</button>
		</div>

		<!-- Escape closes the dialog itself; it must not close the drawer behind it too. -->
		<dialog
			bind:this={dialog}
			onkeydown={(event) => event.key === 'Escape' && event.stopPropagation()}
			aria-labelledby="delete-all-title"
			class="m-auto w-[min(24rem,calc(100vw-2rem))] rounded-2xl bg-white p-6 text-stone-800 shadow-xl backdrop:bg-stone-950/40"
		>
			<p id="delete-all-title" class="text-base leading-relaxed">
				Kas kustutada kõik vestlused? Seda ei saa tagasi võtta.
			</p>
			<div class="mt-6 flex justify-end gap-2">
				<button
					type="button"
					onclick={() => dialog?.close()}
					class="rounded-full border border-stone-300 px-4 py-2 text-sm font-semibold text-stone-700 hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
				>
					Loobu
				</button>
				<button
					type="button"
					onclick={deleteAll}
					class="rounded-full bg-red-700 px-4 py-2 text-sm font-semibold text-white hover:bg-red-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-700"
				>
					Kustuta kõik
				</button>
			</div>
		</dialog>
	{/if}
</div>
