<script lang="ts">
	import { untrack } from 'svelte';
	import type { OpenKind } from '#lib/chat/types.js';
	import { fetchUnitsNear as defaultFetchUnitsNear, type NearUnit } from '#lib/map/api.js';
	import { MSG_TRACK_LOCKED } from '#lib/map/state.svelte.js';
	import type { GpsTracker } from '#lib/map/gps.svelte.js';
	import {
		type FetchUnitsNear,
		LocateLookup,
		MSG_INSECURE,
		MSG_NOTHING_NEAR,
		MSG_UNAVAILABLE,
		type OpenOnMap
	} from '#lib/map/locate.svelte.js';
	import Spinner from './Spinner.svelte';

	interface Props {
		gps: GpsTracker;
		/**
		 * The chat (`ChatStore`): the button waits while an answer streams or a chat loads, and
		 * is disabled while a track records (`locked`, spec 15 §7.4).
		 */
		chat: { streaming: boolean; loading: boolean; locked?: boolean; openOnMap: OpenOnMap };
		fetchUnitsNear?: FetchUnitsNear;
		/** For tests: the 15 s wait. */
		schedule?: (fn: () => void, ms: number) => () => void;
		/** For tests: where the one-time privacy line is remembered. */
		storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
	}

	let {
		gps,
		chat,
		fetchUnitsNear = (point, signal) => defaultFetchUnitsNear(point, signal),
		schedule,
		storage = browserStorage()
	}: Props = $props();

	/** The key of the one-time privacy line (spec 15 §5.2). */
	const PRIVACY_KEY = 'sookurg.locatePrivacySeen';

	function browserStorage(): Storage | null {
		try {
			return localStorage;
		} catch {
			return null;
		}
	}

	// The deps are read once: the component is created with them and they don't change.
	// svelte-ignore state_referenced_locally
	const lookup = new LocateLookup({
		gps,
		fetchUnitsNear: (point, signal) => fetchUnitsNear(point, signal),
		openOnMap: (request) => chat.openOnMap(request),
		...(schedule ? { schedule } : {})
	});

	let button = $state<HTMLButtonElement>();
	/** Shown in this lookup's box, the first time only. */
	let privacyLine = $state(false);

	const locked = $derived(chat.locked ?? false);
	const busy = $derived(chat.streaming || chat.loading || locked);
	const title = $derived(
		!gps.secure
			? MSG_INSECURE
			: locked
				? MSG_TRACK_LOCKED
				: busy
					? 'Oota, kuni vastus on valmis.'
					: undefined
	);

	// Pass the tracker's news (a fix, a status) to the lookup while it waits. The tracker has
	// no callbacks; this is the one place its state reaches the lookup.
	$effect(() => {
		void gps.fix;
		void gps.status;
		untrack(() => lookup.update());
	});

	// Leaving the page (e.g. the chat panel unmounts): stop looking.
	$effect(() => () => lookup.cancel());

	// A track started recording: a lookup still open can't open anything now.
	$effect(() => {
		if (locked) untrack(() => lookup.cancel());
	});

	function toggle() {
		if (lookup.open) return close();
		privacyLine = !seenPrivacy();
		lookup.start();
	}

	function close() {
		lookup.cancel();
		button?.focus();
	}

	async function openOnMap(kind: OpenKind) {
		await lookup.openSelected(kind);
	}

	function onkeydown(event: KeyboardEvent) {
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			close();
		}
	}

	function seenPrivacy(): boolean {
		try {
			if (storage?.getItem(PRIVACY_KEY)) return true;
			storage?.setItem(PRIVACY_KEY, '1');
		} catch {
			// Shown again next time, that's all.
		}
		return false;
	}

	function details(unit: NearUnit): string {
		return [unit.address, unit.place, unit.property_id && `kinnistu ${unit.property_id}`]
			.filter(Boolean)
			.join(', ');
	}
</script>

{#snippet openButtons(unit: NearUnit)}
	<div class="mt-2 flex flex-wrap gap-2">
		{#if unit.property_id}
			{@render openButton('property', 'Ava kogu kinnistu', true)}
		{/if}
		{@render openButton('unit', 'Ava katastriüksus', !unit.property_id)}
	</div>
{/snippet}

{#snippet openButton(kind: OpenKind, label: string, main: boolean)}
	<button
		type="button"
		onclick={() => openOnMap(kind)}
		disabled={busy || lookup.opening !== null}
		class={[
			'flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 disabled:cursor-not-allowed disabled:opacity-60',
			main
				? 'bg-emerald-800 text-white hover:bg-emerald-900'
				: 'border border-stone-300 text-stone-700 hover:bg-stone-100'
		]}
	>
		{#if lookup.opening === kind}
			<Spinner label="Avan kaarti…" />
		{/if}
		{label}
	</button>
{/snippet}

{#if gps.supported}
	<div class="relative shrink-0" {onkeydown} role="presentation">
		<button
			bind:this={button}
			type="button"
			onclick={toggle}
			disabled={!gps.secure || busy}
			{title}
			aria-expanded={lookup.open}
			aria-haspopup="dialog"
			class="flex h-10 items-center gap-2 rounded-xl px-3 text-sm font-medium text-stone-600 hover:bg-stone-100 hover:text-emerald-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 disabled:cursor-not-allowed disabled:text-stone-300 disabled:hover:bg-transparent"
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
				<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z" />
				<circle cx="12" cy="10" r="2.3" />
			</svg>
			<!-- On narrow screens the icon alone, so the message box keeps its room. -->
			<span class="sr-only sm:not-sr-only">Kus ma olen?</span>
		</button>

		{#if lookup.open}
			<div
				{@attach (el) => el.focus()}
				role="dialog"
				aria-label="Kus ma olen?"
				tabindex="-1"
				class="absolute right-0 bottom-full z-20 mb-3 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-stone-200 bg-white p-3 text-sm text-stone-700 shadow-lg focus:outline-none"
			>
				<div aria-live="polite">
					{#if lookup.phase === 'waiting'}
						<p class="flex items-center gap-2 text-stone-600">
							<Spinner label="" />
							Otsin asukohta…{#if lookup.best}&nbsp;±{Math.round(lookup.best.accuracy)} m{/if}
						</p>
						{#if gps.status === 'unavailable'}
							<p class="mt-1 text-amber-800">{MSG_UNAVAILABLE}</p>
						{/if}
					{:else if lookup.phase === 'searching'}
						<p class="flex items-center gap-2 text-stone-600">
							<Spinner label="" />
							Otsin katastriüksusi…
						</p>
					{:else if lookup.phase === 'error'}
						<p class="text-red-700">{lookup.error}</p>
					{:else if lookup.phase === 'result'}
						{@const inside = lookup.inside}
						{@const selected = lookup.selected}
						{#if inside}
							<p class="font-semibold text-stone-900">
								Oled katastriüksusel {inside.cadastral_id}
							</p>
							{#if details(inside)}
								<p class="text-stone-600">{details(inside)}</p>
							{/if}
							{#if selected === inside}
								{@render openButtons(inside)}
							{:else}
								<button
									type="button"
									onclick={() => lookup.select(inside.cadastral_id)}
									class="mt-1 text-sm text-emerald-800 underline hover:text-emerald-950"
								>
									Vali see
								</button>
							{/if}
						{:else if lookup.units.length === 0}
							<p class="text-stone-600">{MSG_NOTHING_NEAR}</p>
						{:else}
							<p class="text-stone-600">Sa ei ole üheski katastriüksuses. Vali lähim:</p>
						{/if}

						{#if lookup.nearby.length > 0}
							<p class="mt-3 font-medium text-stone-800">Lähedal:</p>
							<ul class="mt-1 space-y-1">
								{#each lookup.nearby as unit (unit.cadastral_id)}
									<li>
										<button
											type="button"
											onclick={() => lookup.select(unit.cadastral_id)}
											aria-pressed={selected === unit}
											class={[
												'w-full rounded-lg px-2 py-1.5 text-left hover:bg-stone-100',
												selected === unit && 'bg-emerald-50 ring-1 ring-emerald-700'
											]}
										>
											<span class="flex justify-between gap-2">
												<span class="font-medium text-stone-900">{unit.cadastral_id}</span>
												<span class="text-stone-500">{unit.distance_m} m</span>
											</span>
											{#if details(unit)}
												<span class="block text-xs text-stone-600">{details(unit)}</span>
											{/if}
										</button>
										{#if selected === unit}
											<div class="px-2 pb-1">{@render openButtons(unit)}</div>
										{/if}
									</li>
								{/each}
							</ul>
						{/if}

						{#if lookup.error}
							<p class="mt-2 text-red-700">{lookup.error}</p>
						{/if}
					{/if}
					{#if lookup.imprecise !== null && lookup.phase !== 'waiting'}
						<p class="mt-2 text-amber-800">Asukoht on ebatäpne (±{lookup.imprecise} m).</p>
					{/if}
				</div>

				{#if privacyLine}
					<p class="mt-3 text-xs text-stone-500">
						Asukoht saadetakse kinnistute leidmiseks Maa- ja Ruumiametile; seda ei salvestata.
					</p>
				{/if}

				<div class="mt-3 flex justify-end">
					<button
						type="button"
						onclick={close}
						class="rounded-lg px-3 py-1.5 text-sm text-stone-600 hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
					>
						{lookup.phase === 'result' || lookup.phase === 'error' ? 'Sulge' : 'Loobu'}
					</button>
				</div>
			</div>
		{/if}
	</div>
{/if}
