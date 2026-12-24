<script lang="ts">
	/**
	 * The GPS part of the "Mõõtmine" box (spec 15 §6, §7): the "GPS" toggle, the position's
	 * status, "Punktid" / "Rada" in the multi-point line tool, "Lisa punkt" (in track mode
	 * "● Alusta" instead, spec 16 §5.7), the track's buttons, and the border question. The map panel runs a tap through its click path
	 * (`ontap`) and passes the track's fixes on itself. "Lõpeta", "Võta tagasi" and
	 * "Katkesta" are the panel's, as for any line being drawn (a track is one).
	 */
	import type { GpsTracker } from '#lib/map/gps.svelte.js';
	import { MSG_INSECURE } from '#lib/map/locate.svelte.js';
	import { MAX_LINE_POINTS, type LonLat } from '#lib/map/measure.js';
	import { MSG_FINISH_TRACK, type AreaRefusal, type MapState } from '#lib/map/state.svelte.js';
	import { MAX_FIX_AGE, usable } from '#lib/map/track.js';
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
	}

	let {
		gps,
		map,
		ontap,
		onanswer = () => {},
		now = Date.now,
		busy = false,
		onstart = () => {}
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

	const MSG_WAIT_FIX = 'Ootan täpset asukohta.';

	/**
	 * "GPS": on from the tap, so the screen lock may start; the dot comes on with it. Locked on
	 * while a track records (spec 16 §5.9).
	 */
	function toggleGps() {
		const on = !map.gpsMode;
		if (!map.setGpsMode(on)) return;
		gps.want('measure', on);
		if (on) gps.want('map', true);
	}

	const trackMode = $derived(map.tool === 'path' && map.gpsTrack);
	const endQuestion = $derived(map.borderQuestion?.at === 'end');

	/** Why "Lisa punkt" can't add a point now; null when it can. */
	const tapBlocked = $derived.by((): string | null => {
		if (!good) return MSG_WAIT_FIX;
		if (endQuestion) return 'Vasta enne piiri küsimusele.';
		if (map.areaChoice) return 'Vali enne, kumb pool jääb alaks.';
		if (map.recording) {
			return map.canPinTrackPoint ? null : 'Rohkem käsitsi punkte joonele ei mahu. Lõpeta joon.';
		}
		if (map.tool === 'area') {
			return map.areaPoints.length === 0 && !map.canStartArea ? 'Rohkem alasid ei mahu.' : null;
		}
		if (map.linePoints.length === 0) {
			return map.canStartMeasurement ? null : 'Rohkem mõõtmisi ei mahu.';
		}
		const full = map.tool === 'path' && map.linePoints.length >= MAX_LINE_POINTS;
		return full ? `Kõige rohkem ${MAX_LINE_POINTS} punkti. Lõpeta joon.` : null;
	});

	function tap() {
		if (fix && tapBlocked === null) ontap(fix.point);
	}

	/** Why "Alusta" can't start a track now (also shown under it); null when it can. */
	const startBlocked = $derived.by((): string | null => {
		if (gps.status === 'denied') return 'Asukoha luba puudub.';
		if (gps.status === 'unavailable') return 'Asukohta ei leia.';
		if (!good) return MSG_WAIT_FIX;
		if (busy) return 'Ootan vastust.';
		if (endQuestion) return 'Vasta enne piiri küsimusele.';
		if (map.canStartTrack) return null;
		return map.linePoints.length > 0
			? `Kõige rohkem ${MAX_LINE_POINTS} punkti. Lõpeta joon.`
			: 'Rohkem mõõtmisi ei mahu.';
	});

	function start() {
		if (fix && startBlocked === null && map.startTrack(fix.point)) onstart();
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
</script>

<div class="flex flex-col gap-1.5">
	{#if gps.supported}
		<button
			type="button"
			onclick={toggleGps}
			disabled={!gps.secure || map.recording}
			aria-pressed={map.gpsMode}
			title={!gps.secure ? MSG_INSECURE : map.recording ? MSG_FINISH_TRACK : 'Punktid asukohast'}
			class={[
				'flex items-center gap-1.5 self-start rounded-md px-2 py-0.5 font-medium shadow-xs ring-1 transition-colors ring-inset focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-emerald-700 disabled:cursor-not-allowed',
				map.gpsMode
					? 'bg-blue-600 text-white ring-blue-700 enabled:hover:bg-blue-700'
					: 'bg-white text-stone-700 ring-stone-300 hover:bg-stone-50 hover:text-stone-900 disabled:text-stone-400'
			]}
		>
			<svg
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="2"
				stroke-linejoin="round"
				class="size-3.5"
				aria-hidden="true"
			>
				<path d="M3 11 21 3l-8 18-2-8-8-2Z" />
			</svg>
			GPS
		</button>
	{/if}

	{#if map.borderQuestion}
		{@const question = map.borderQuestion}
		<div class="flex flex-col gap-1 rounded-md bg-white p-1.5 ring-1 ring-blue-200 ring-inset">
			<p class="font-semibold text-stone-900" aria-live="polite">
				{question.at === 'start' ? 'Algpunkt' : 'Lõpp-punkt'} on piirist
				{Math.round(question.candidates[0].distance)} m kaugusel.
			</p>
			<div role="radiogroup" aria-label="Piir" class="flex flex-col">
				{#each question.candidates as candidate (candidate.key)}
					<label class="flex items-center gap-1.5">
						<input
							type="radio"
							name="border-question"
							checked={candidate.key === question.chosen.key}
							onchange={() => map.chooseBorder(candidate.key)}
							class="size-3.5 border-stone-400 text-blue-600 focus:ring-blue-600"
						/>
						<span>
							{outlineName(candidate.name)} ·
							<span class="tabular-nums">{Math.round(candidate.distance)} m</span>
						</span>
					</label>
				{/each}
			</div>
			<div class="flex flex-wrap gap-1.5">
				<button type="button" onclick={() => answer(true)} class={BUTTON_CLASS}>
					Pane piirile
				</button>
				<button type="button" onclick={() => answer(false)} class={BUTTON_CLASS}>
					Jäta siia
				</button>
				{#if question.at === 'end'}
					<button
						type="button"
						onclick={() => map.closeBorderQuestion()}
						title="Ära lõpeta, jätka mõõtmist"
						class={BUTTON_CLASS}
					>
						Tagasi
					</button>
				{/if}
			</div>
		</div>
	{/if}

	{#if map.gpsMode && gps.supported && gps.secure}
		<p
			class={[
				'max-w-52',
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
		{#if gps.status === 'on' && gps.screenLock === 'none'}
			<p class="max-w-52 text-stone-500">Hoia ekraan sees, muidu GPS peatub.</p>
		{/if}

		{#if map.tool === 'path' && !map.recording}
			<SegmentedControl
				label="GPS-i punktid"
				size="sm"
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
				<p class="max-w-52 text-amber-700" aria-live="polite">Rada on liiga pikk. Lõpeta joon.</p>
			{:else if map.paused}
				<p class="max-w-52 text-stone-600" aria-live="polite">Peatatud. Uusi punkte ei lisata.</p>
			{/if}
			{#if !map.recording}
				<button
					type="button"
					onclick={start}
					disabled={startBlocked !== null}
					title={startBlocked ?? 'Alusta rada sinu asukohast'}
					class={[
						MAIN_BUTTON_CLASS,
						'flex items-center justify-center gap-2 bg-red-600 hover:bg-red-700 focus-visible:outline-red-700'
					]}
				>
					<span class="size-2.5 rounded-full bg-current" aria-hidden="true"></span>
					Alusta
				</button>
				{#if startBlocked}
					<p class="max-w-52 text-stone-600">{startBlocked}</p>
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
		{#if gps.status === 'on' && (!trackMode || map.recording)}
			<button
				type="button"
				onclick={tap}
				disabled={tapBlocked !== null}
				title={tapBlocked ?? 'Lisa punkt sinu asukohta'}
				class={[MAIN_BUTTON_CLASS, 'bg-blue-600 hover:bg-blue-700 focus-visible:outline-blue-700']}
			>
				Lisa punkt
			</button>
		{/if}
	{/if}
</div>
