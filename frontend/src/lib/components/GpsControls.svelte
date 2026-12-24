<script lang="ts">
	/**
	 * The GPS part of the "Mõõtmine" box (spec 15 §6, §7): the "GPS" toggle, the position's
	 * status, "Punktid" / "Rada" in the multi-point line tool, "Lisa punkt" (in track mode
	 * "● Alusta" instead, spec 16 §5.7), the track's buttons, and the border question. The map panel runs a tap through its click path
	 * (`ontap`) and passes the track's fixes on itself. "Lõpeta", "Võta tagasi" and
	 * "Katkesta" are the panel's, as for any line being drawn (a track is one).
	 */
	import { TOUCH_BUTTON_CLASS } from '#lib/map/classes.js';
	import { startBlocked, tapBlocked } from '#lib/map/gps-buttons.js';
	import type { GpsTracker } from '#lib/map/gps.svelte.js';
	import type { LonLat } from '#lib/map/measure.js';
	import type { AreaRefusal, MapState } from '#lib/map/state.svelte.js';
	import { MAX_FIX_AGE, usable } from '#lib/map/track.js';
	import GpsToggle from './GpsToggle.svelte';
	import SegmentedControl from './SegmentedControl.svelte';

	interface Props {
		gps: GpsTracker;
		map: MapState;
		/** "Lisa punkt": what a click at `point` would do, not snapped (spec 15 §7.1). */
		ontap: (point: LonLat) => void;
		/** The border question was answered: the area's refusal, if any, for the box's line. */
		onanswer?: (result: true | AreaRefusal) => void;
		/** The clock for a fix's age; `Date.now` by default. */
		now?: () => number;
		/**
		 * An answer streams (or a chat loads): "Alusta" waits, so no answer can switch the map
		 * while a track records (spec 15 §7.4).
		 */
		busy?: boolean;
		/** "Alusta" started a track: the panel brings the map to the position and follows it. */
		onstart?: () => void;
		/**
		 * For a thumb, in the phone's sheet (spec 16 §5.3): bigger, and without what the bar's row
		 * shows ("Lisa punkt", "Alusta", "Peata" / "Jätka", a good fix's accuracy) and "GPS", which
		 * `MeasureBox` puts beside the drawing buttons.
		 */
		touch?: boolean;
	}

	let {
		gps,
		map,
		ontap,
		onanswer = () => {},
		now = Date.now,
		busy = false,
		onstart = () => {},
		touch = false
	}: Props = $props();

	/**
	 * Re-checked every second while GPS mode is on (nothing else here reads it), so a fix
	 * that grows old greys out with no new one.
	 */
	let clock = $state(0);
	$effect(() => {
		if (!map.gpsMode) return;
		clock = now();
		const timer = setInterval(() => (clock = now()), 1000);
		return () => clearInterval(timer);
	});

	const fix = $derived(gps.status === 'on' ? gps.fix : null);
	const good = $derived(fix !== null && usable(fix, clock));
	const tooOld = $derived(fix !== null && clock - fix.time > MAX_FIX_AGE);

	const trackMode = $derived(map.tool === 'path' && map.gpsTrack);

	const noTap = $derived(tapBlocked(map, good));
	const noStart = $derived(startBlocked(map, { status: gps.status, good, busy }));

	function tap() {
		if (fix && noTap === null) ontap(fix.point);
	}

	function start() {
		if (fix && noStart === null && map.startTrack(fix.point)) onstart();
	}

	function answer(onBorder: boolean) {
		onanswer(map.answerBorder(onBorder));
	}

	/** An outline's name as in the snapping tooltips: "Eraldis 14", "Kinnistu piir". */
	function outlineName(name: string): string {
		if (name === 'kinnistu') return 'Kinnistu piir';
		return name.charAt(0).toUpperCase() + name.slice(1);
	}

	const BUTTON_CLASS =
		'rounded-md bg-white px-2 py-1 font-medium text-stone-700 shadow-xs ring-1 ring-stone-300 transition-colors ring-inset hover:bg-stone-50 hover:text-stone-900 disabled:text-stone-400 disabled:hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-emerald-700';
	/** The one big button; its colours are the button's own. */
	const MAIN_BUTTON_CLASS =
		'min-h-12 w-full rounded-lg px-3 text-sm font-semibold text-white shadow-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 disabled:bg-stone-200 disabled:text-stone-500';

	/** Keeps the wide layout's box at its width. */
	const textWidth = $derived(!touch && 'max-w-52');
	const questionButton = $derived(touch ? `${TOUCH_BUTTON_CLASS} min-h-11` : BUTTON_CLASS);
</script>

<div class={['flex flex-col', touch ? 'gap-2.5' : 'gap-1.5']}>
	{#if gps.supported && !touch}
		<GpsToggle {gps} {map} />
	{/if}

	{#if map.borderQuestion}
		{@const question = map.borderQuestion}
		<div
			class={[
				'flex flex-col bg-white ring-1 ring-blue-200 ring-inset',
				touch ? 'gap-2 rounded-lg p-2.5' : 'gap-1 rounded-md p-1.5'
			]}
			data-question
		>
			<p class="font-semibold text-stone-900" aria-live="polite">
				{question.at === 'start' ? 'Algpunkt' : 'Lõpp-punkt'} on piirist
				{Math.round(question.candidates[0].distance)} m kaugusel.
			</p>
			<div role="radiogroup" aria-label="Piir" class="flex flex-col">
				{#each question.candidates as candidate (candidate.key)}
					<label class={['flex items-center', touch ? 'min-h-10 gap-2.5' : 'gap-1.5']}>
						<input
							type="radio"
							name="border-question"
							checked={candidate.key === question.chosen.key}
							onchange={() => map.chooseBorder(candidate.key)}
							class={[
								'border-stone-400 text-blue-600 focus:ring-blue-600',
								touch ? 'size-4.5' : 'size-3.5'
							]}
						/>
						<span>
							{outlineName(candidate.name)} ·
							<span class="tabular-nums">{Math.round(candidate.distance)} m</span>
						</span>
					</label>
				{/each}
			</div>
			<div class="flex flex-wrap gap-1.5">
				<button
					type="button"
					onclick={() => answer(true)}
					class={[
						questionButton,
						touch && 'flex-1 bg-blue-600! font-semibold text-white! ring-blue-600!'
					]}
				>
					Pane piirile
				</button>
				<button
					type="button"
					onclick={() => answer(false)}
					class={[questionButton, touch && 'flex-1']}
				>
					Jäta siia
				</button>
				{#if question.at === 'end'}
					<button
						type="button"
						onclick={() => map.closeBorderQuestion()}
						title="Ära lõpeta, jätka mõõtmist"
						class={questionButton}
					>
						Tagasi
					</button>
				{/if}
			</div>
		</div>
	{/if}

	{#if map.gpsMode && gps.supported && gps.secure}
		{#if !touch || !good}
			<p
				class={[
					textWidth,
					(fix !== null && !good) || gps.status === 'denied' ? 'text-amber-700' : 'text-stone-600'
				]}
				aria-live="polite"
			>
				{#if gps.status === 'starting'}
					Otsin asukohta…
				{:else if gps.status === 'denied'}
					Asukoha luba puudub. Luba see brauseri seadetes.
				{:else if gps.status === 'unavailable'}
					Asukohta ei õnnestu leida.
				{:else if fix && tooOld}
					Asukoht puudub. Oota…
				{:else if fix && !good}
					Täpsus ±{Math.round(fix.accuracy)} m. Oota, kuni täpsus paraneb.
				{:else if fix}
					Täpsus ±{Math.round(fix.accuracy)} m
				{/if}
			</p>
		{/if}
		{#if gps.status === 'on' && gps.screenLock === 'none'}
			<p class={[textWidth, 'text-stone-500']}>Hoia ekraan sees, muidu GPS peatub.</p>
		{/if}

		{#if map.tool === 'path' && !map.recording}
			<SegmentedControl
				label="GPS-i punktid"
				size={touch ? 'touch' : 'sm'}
				options={[
					{ id: 'taps', label: 'Punktid', title: 'Lisa punkt nupuga' },
					{ id: 'track', label: 'Rada', title: 'Salvesta käidud rada' }
				]}
				value={map.gpsTrack ? 'track' : 'taps'}
				onselect={(id) => (map.gpsTrack = id === 'track')}
			/>
		{/if}

		{#if trackMode}
			{#if map.recording && map.trackFull}
				<p class={[textWidth, 'text-amber-700']} aria-live="polite">
					Rada on liiga pikk. Lõpeta joon.
				</p>
			{:else if map.paused}
				<p class={[textWidth, 'text-stone-600']} aria-live="polite">
					Peatatud. Uusi punkte ei lisata.
				</p>
			{/if}
			{#if touch}
				<!-- The buttons are in the bar's row. -->
			{:else if !map.recording}
				<button
					type="button"
					onclick={start}
					disabled={noStart !== null}
					title={noStart ?? 'Alusta rada sinu asukohast'}
					class={[
						MAIN_BUTTON_CLASS,
						'flex items-center justify-center gap-2 bg-red-600 hover:bg-red-700 focus-visible:outline-red-700'
					]}
				>
					<span class="size-2.5 rounded-full bg-current" aria-hidden="true"></span>
					Alusta
				</button>
				{#if noStart}
					<p class={[textWidth, 'text-stone-600']}>{noStart}</p>
				{/if}
			{:else if map.paused}
				<button
					type="button"
					onclick={() => map.resumeTrack()}
					class={[BUTTON_CLASS, 'self-start']}
				>
					Jätka
				</button>
			{:else}
				<button type="button" onclick={() => map.pauseTrack()} class={[BUTTON_CLASS, 'self-start']}>
					Peata
				</button>
			{/if}
		{/if}

		<!-- Before a track starts, "Alusta" is the one main button. -->
		{#if !touch && gps.status === 'on' && (!trackMode || map.recording)}
			<button
				type="button"
				onclick={tap}
				disabled={noTap !== null}
				title={noTap ?? 'Lisa punkt sinu asukohta'}
				class={[MAIN_BUTTON_CLASS, 'bg-blue-600 hover:bg-blue-700 focus-visible:outline-blue-700']}
			>
				Lisa punkt
			</button>
		{/if}
	{/if}
</div>
