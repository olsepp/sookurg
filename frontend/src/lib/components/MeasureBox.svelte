<script lang="ts">
	/**
	 * The body of the map's "Mõõtmine" part (spec 16 §10): the unit switch, the finished lines
	 * and areas, the hints, the drawing buttons, the questions, the GPS part and the save error.
	 * The same code for the box over a wide map and, with `touch`, for the phone's sheet. What
	 * needs the OpenLayers map stays in the panel, which passes it as callbacks.
	 */
	import {
		BOX_BUTTON_CLASS,
		CHECKBOX_CLASS,
		FOCUS_CLASS,
		REMOVE_CLASS,
		TOUCH_BUTTON_CLASS
	} from '#lib/map/classes.js';
	import type { GpsTracker } from '#lib/map/gps.svelte.js';
	import {
		formatArea,
		formatDistance,
		makeLine,
		MAX_AREAS,
		MAX_LINE_POINTS,
		MAX_MEASUREMENTS,
		MEASURE_UNITS,
		type LonLat,
		type Measurement
	} from '#lib/map/measure.js';
	import { MAX_NOTES } from '#lib/map/notes.js';
	import type { MapState } from '#lib/map/state.svelte.js';
	import { smoothSlide } from '#lib/motion.js';
	import GpsControls from './GpsControls.svelte';
	import GpsToggle from './GpsToggle.svelte';
	import SegmentedControl from './SegmentedControl.svelte';

	interface Props {
		map: MapState;
		/** The phone's position; without it there is no GPS part. */
		gps?: GpsTracker;
		/** An answer streams (or a chat loads): "Alusta" waits for it. */
		busy?: boolean;
		/**
		 * Laid out for a thumb (spec 16 §5.3): buttons and rows at least 40 px high, a question's
		 * buttons 44 px, "Puuduta" for "Klõpsa", and nothing the phone bar's own row shows
		 * ("Lisa punkt", "Alusta", "Peata" / "Jätka", "Lõpeta", the total, the accuracy).
		 */
		touch?: boolean;
		/** Why the area refused a point (the panel sets it too, from the pointer). */
		refusal?: 'sides' | 'border' | null;
		/** "Katkesta" of a recording track has asked "Loobu rajast?". */
		discardAsked?: boolean;
		/** The line a track has just become, while "Salvestatud" shows. */
		savedTrack?: Measurement;
		/** "Lisa punkt": what a click at `point` would do. */
		ontap: (point: LonLat) => void;
		/** "Alusta" started a track. */
		onstart?: () => void;
		continueDrawing: () => void;
		undoAreaPoint: () => void;
		cancelArea: () => void;
		/** "Katkesta" of a line: a recording track asks first. */
		cancelLine: () => void;
		/** "Tagasi" of "Loobu rajast?". */
		keepRecording: () => void;
		/** `touch`: a tap on "GPS", locked on while a track records. */
		onlocked?: () => void;
	}

	let {
		map,
		gps,
		busy = false,
		touch = false,
		refusal = $bindable(null),
		discardAsked = false,
		savedTrack,
		ontap,
		onstart,
		continueDrawing,
		undoAreaPoint,
		cancelArea,
		cancelLine,
		keepRecording,
		onlocked
	}: Props = $props();

	/** The m / ha / km switch's segments. */
	const UNIT_OPTIONS = MEASURE_UNITS.map((unit) => ({ id: unit, label: unit }));

	/** A measuring tool is on (not `select` or `note`). */
	const measuring = $derived(map.tool === 'measure' || map.tool === 'path' || map.tool === 'area');
	/** Finished lines and areas together, for "Eemalda kõik". */
	const totalMeasured = $derived(map.measurements.length + map.areas.length);
	const trackMode = $derived(map.tool === 'path' && map.gpsMode && map.gpsTrack);
	const drawingArea = $derived(map.tool === 'area' && map.areaPoints.length > 0);
	const drawingLine = $derived(
		(map.tool === 'measure' || map.tool === 'path') && map.linePoints.length > 0
	);
	/** The total of the multi-point line being drawn, its placed points only (spec 12 §6.4). */
	const drawnLength = $derived(makeLine(0, map.sketch.linePoints).meters);

	const verb = $derived(touch ? 'Puuduta' : 'Klõpsa');
	const button = $derived(touch ? `${TOUCH_BUTTON_CLASS} min-h-10` : BOX_BUTTON_CLASS);
	const questionButton = $derived(touch ? `${TOUCH_BUTTON_CLASS} min-h-11` : BOX_BUTTON_CLASS);
	/** "Katkesta" for a thumb is red: it throws work away. */
	const cancelColor = $derived(touch && 'text-red-700! ring-red-200!');
	/** Keeps the wide layout's box at its width. */
	const textWidth = $derived(!touch && 'max-w-52');

	/** The buttons of the line or area being drawn show; for a thumb "GPS" is in their row. */
	const drawingButtons = $derived(
		map.tool === 'path'
			? (drawingLine || map.recording) && !(discardAsked && map.recording)
			: drawingArea && map.areaChoice === null
	);

	let cancelButton = $state<HTMLElement | null>(null);

	/** The focus back on "Katkesta", after "Loobu rajast?" closed. */
	export function focusCancel(): void {
		cancelButton?.focus();
	}
</script>

<!-- A finished track, for a few seconds (spec 16 §5.9). -->
{#snippet savedText(meters: number)}
	<span class="font-semibold text-emerald-800">
		Salvestatud: <span class="tabular-nums">{formatDistance(meters, map.measureUnit)}</span>
	</span>
{/snippet}

{#snippet savedLine(meters: number)}
	<p aria-live="polite">{@render savedText(meters)}</p>
{/snippet}

<!-- An eye that hides measurements on the map: pressed (crossed out) while they are hidden.
     `label` names it for screen readers, the same either way; `title` says what a click does. -->
{#snippet eyeButton(hidden: boolean, label: string, title: string, onclick: () => void)}
	<button
		type="button"
		{onclick}
		aria-pressed={hidden}
		aria-label={label}
		{title}
		class={[
			'grid shrink-0 place-items-center rounded-md text-stone-400 transition-colors hover:bg-white hover:text-stone-800 aria-pressed:text-fuchsia-700',
			FOCUS_CLASS,
			touch ? 'size-10' : 'size-6'
		]}
	>
		<svg
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="1.8"
			stroke-linecap="round"
			stroke-linejoin="round"
			class={touch ? 'size-5' : 'size-4'}
			aria-hidden="true"
		>
			<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
			<circle cx="12" cy="12" r="2.75" />
			{#if hidden}
				<path d="M4 4l16 16" />
			{/if}
		</svg>
	</button>
{/snippet}

{#snippet touchGps()}
	{#if touch && gps?.supported && measuring}
		<GpsToggle {gps} {map} touch {onlocked} />
	{/if}
{/snippet}

<div class={['flex flex-col', touch ? 'gap-2.5 text-sm' : 'gap-1.5 text-xs']}>
	<div class="flex items-center gap-1.5">
		<span class="font-semibold text-stone-800">Mõõtmine</span>
		<!-- All at once, like "Eemalda kõik": only with several. -->
		{#if totalMeasured > 1}
			{@const all = map.allHidden}
			{@render eyeButton(
				all,
				'Peida kõik mõõtmised kaardil',
				all ? 'Näita kõiki mõõtmisi kaardil' : 'Peida kõik mõõtmised kaardil',
				() => map.setAllHidden(!all)
			)}
		{/if}
		<span class="flex-1"></span>
		<SegmentedControl
			label="Mõõtühik"
			size={touch ? 'touch' : 'sm'}
			options={UNIT_OPTIONS}
			value={map.measureUnit}
			onselect={(unit) => (map.measureUnit = unit)}
		/>
	</div>
	{#if map.sketch.measurements.length > 0}
		{@const several = map.sketch.measurements.length > 1}
		<ol class="flex flex-col" aria-label="Mõõtmised">
			{#each map.sketch.measurements as line, index (line.id)}
				{@const hidden = map.hidden.has(line.id)}
				{@const name = several ? `mõõtmine ${index + 1}` : 'mõõtmine'}
				<li
					transition:smoothSlide
					class={['flex items-center gap-1', touch && 'min-h-10']}
					title={line.points.length > 2 ? `Murdjoon, ${line.segments.length} lõiku` : undefined}
				>
					<span
						class={['flex flex-1 items-center gap-2 transition-opacity', hidden && 'opacity-50']}
					>
						{#if several}
							<span class="w-3 text-stone-500 tabular-nums">{index + 1}</span>
						{/if}
						<span class="font-semibold text-stone-900 tabular-nums">
							{formatDistance(line.meters, map.measureUnit)}
						</span>
					</span>
					{@render eyeButton(
						hidden,
						`Peida ${name} kaardil`,
						hidden ? 'Näita kaardil' : 'Peida kaardil',
						() => map.toggleHidden(line.id)
					)}
					<button
						type="button"
						onclick={() => map.removeMeasurement(line.id)}
						aria-label={several ? `Eemalda mõõtmine ${index + 1}` : 'Eemalda mõõtmine'}
						title="Eemalda mõõtmine"
						class={[REMOVE_CLASS, touch && 'grid size-10 shrink-0 place-items-center']}
					>
						✕
					</button>
				</li>
			{/each}
		</ol>
	{/if}
	{#if map.sketch.areas.length > 0}
		{@const several = map.sketch.areas.length > 1}
		<ol class="flex flex-col" aria-label="Pindalad">
			{#each map.sketch.areas as area, index (area.id)}
				{@const hidden = map.hidden.has(area.id)}
				{@const name = several ? `pindala ${index + 1}` : 'pindala'}
				<li
					transition:smoothSlide
					class={['flex items-center gap-1', touch && 'min-h-10']}
					title={area.border ? `Suletud piiri mööda: ${area.border.name}` : undefined}
				>
					<span
						class={['flex flex-1 items-center gap-2 transition-opacity', hidden && 'opacity-50']}
					>
						<span
							class="size-3 shrink-0 rounded-sm border-2 border-fuchsia-600 bg-fuchsia-200"
							aria-hidden="true"
						></span>
						{#if several}
							<span class="w-3 text-stone-500 tabular-nums">{index + 1}</span>
						{/if}
						<span class="font-semibold text-stone-900 tabular-nums">
							{formatArea(area.squareMeters, map.measureUnit)}
						</span>
					</span>
					{@render eyeButton(
						hidden,
						`Peida ${name} kaardil`,
						hidden ? 'Näita kaardil' : 'Peida kaardil',
						() => map.toggleHidden(area.id)
					)}
					<button
						type="button"
						onclick={() => map.removeArea(area.id)}
						aria-label={several ? `Eemalda pindala ${index + 1}` : 'Eemalda pindala'}
						title="Eemalda pindala"
						class={[REMOVE_CLASS, touch && 'grid size-10 shrink-0 place-items-center']}
					>
						✕
					</button>
				</li>
			{/each}
		</ol>
	{/if}
	{#if map.dragBlocked}
		<p class={[textWidth, 'text-red-700']} aria-live="polite">
			Ala küljed ei tohi ristuda. Siin lahti lastes läheb punkt tagasi.
		</p>
	{/if}
	{#if savedTrack && map.tool !== 'path'}
		<!-- "Lõpeta rada" switched the tool, which has its own hint. -->
		{@render savedLine(savedTrack.meters)}
	{/if}
	{#if map.tool === 'measure'}
		<p class="text-stone-600" aria-live="polite">
			{#if map.linePoints.length > 0}
				{verb} lõpp-punkti.
			{:else if map.canStartMeasurement}
				{verb} kaardil alguspunkti.
			{:else}
				Kõige rohkem {MAX_MEASUREMENTS} mõõtmist. Uue jaoks eemalda mõni.
			{/if}
		</p>
	{:else if map.tool === 'path'}
		{@const count = map.linePoints.length}
		<p class={[textWidth, 'text-stone-600']} aria-live="polite">
			{#if savedTrack && !drawingLine}
				{@render savedText(savedTrack.meters)}
			{:else if !map.recording && count >= MAX_LINE_POINTS}
				Kõige rohkem {MAX_LINE_POINTS} punkti. Lõpeta joon.
			{:else if trackMode && !map.recording && (count > 0 || map.canStartMeasurement)}
				Rada pole alustatud. Vajuta „Alusta“ ja kõnni.
			{:else if count >= 2}
				{verb} järgmist punkti. Lõpeta viimasel punktil{touch ? '' : ' või Enteriga'}.
			{:else if count === 1}
				{verb} järgmist punkti.
			{:else if map.canStartMeasurement}
				{verb} kaardil joone esimest punkti.
			{:else}
				Kõige rohkem {MAX_MEASUREMENTS} mõõtmist. Uue jaoks eemalda mõni.
			{/if}
		</p>
		<!-- A track whose points were all taken back still has its ways out. -->
		{#if drawingLine || map.recording}
			{#if !touch}
				<p class="text-stone-600">
					Kokku:
					<span class="font-semibold text-stone-900 tabular-nums">
						{formatDistance(drawnLength, map.measureUnit)}
					</span>
				</p>
			{/if}
			{#if discardAsked && map.recording}
				<div
					class="flex flex-col gap-1 rounded-md bg-white p-1.5 ring-1 ring-red-200 ring-inset"
					role="group"
					aria-labelledby="discard-question"
				>
					<p id="discard-question" class="font-semibold text-stone-900">
						Loobu rajast?
						<span class="tabular-nums">{formatDistance(drawnLength, map.measureUnit)}</span>
						läheb kaotsi.
					</p>
					<div class="flex flex-wrap gap-1.5">
						<button
							type="button"
							onclick={() => map.cancelLine()}
							class={[questionButton, 'text-red-700!']}
						>
							Loobu
						</button>
						<!-- The safe answer has the focus. -->
						<button
							type="button"
							{@attach (button) => button.focus()}
							onclick={keepRecording}
							title="Jätka rada (Esc)"
							class={questionButton}
						>
							Tagasi
						</button>
					</div>
				</div>
			{:else}
				<div class="flex flex-wrap gap-1.5">
					{@render touchGps()}
					{#if !touch}
						<button
							type="button"
							onclick={() => map.finishLine()}
							disabled={!map.canFinishLine}
							title="Lõpeta joon (Enter)"
							class={[button, 'disabled:text-stone-400 disabled:hover:bg-white']}
						>
							Lõpeta
						</button>
					{/if}
					<button
						type="button"
						onclick={() => map.undoLinePoint()}
						title="Eemalda viimane punkt (Backspace)"
						class={button}
					>
						Võta tagasi
					</button>
					<button
						type="button"
						bind:this={cancelButton}
						onclick={cancelLine}
						title={map.recording ? 'Loobu rajast' : 'Loobu joonest (Esc)'}
						class={[button, cancelColor]}
					>
						Katkesta
					</button>
				</div>
			{/if}
		{/if}
	{:else if map.tool === 'area' && map.areaChoice}
		{@const choice = map.areaChoice}
		<p class={[textWidth, 'text-stone-600']} aria-live="polite" data-question>
			Vali, kumb pool jääb alaks.
		</p>
		{#if choice.options.length > 1}
			<label class="flex items-center gap-2">
				Piir:
				<select
					value={choice.chosen.key}
					onchange={(event) => map.setChoiceOutline(event.currentTarget.value)}
					class={[
						'min-w-0 flex-1 rounded-md border-stone-300 py-0 pr-7 focus:border-emerald-700 focus:ring-emerald-700',
						touch ? 'min-h-10 pl-2.5 text-base' : 'pl-1.5 text-xs'
					]}
				>
					{#each choice.options as option (option.key)}
						<option value={option.key}>{option.name}</option>
					{/each}
				</select>
			</label>
		{/if}
		<div class="flex flex-wrap gap-1.5">
			{#each choice.chosen.sides as side, i (i)}
				<button
					type="button"
					onclick={() => map.chooseSide(i)}
					disabled={!side.valid}
					class={[questionButton, 'tabular-nums disabled:text-stone-400']}
				>
					Pool {i + 1} · {formatArea(side.squareMeters, map.measureUnit)}
				</button>
			{/each}
		</div>
		<div class="flex flex-wrap gap-1.5">
			<button
				type="button"
				onclick={continueDrawing}
				title="Joonista edasi, viimane punkt jääb"
				class={questionButton}
			>
				Jätka
			</button>
			<button
				type="button"
				onclick={undoAreaPoint}
				title="Eemalda viimane punkt (Backspace)"
				class={questionButton}
			>
				Võta tagasi
			</button>
			<button
				type="button"
				onclick={cancelArea}
				title="Loobu alast (Esc)"
				class={[questionButton, cancelColor]}
			>
				Katkesta
			</button>
		</div>
	{:else if map.tool === 'note'}
		<p class={[textWidth, 'text-stone-600']} aria-live="polite">
			{#if map.canAddNote}
				{verb} kaardil kohta, kuhu märge lisada.
			{:else}
				Kõige rohkem {MAX_NOTES} märget. Uue jaoks kustuta mõni.
			{/if}
		</p>
	{:else if map.tool === 'area'}
		<p class={[textWidth, refusal ? 'text-red-700' : 'text-stone-600']} aria-live="polite">
			{#if refusal === 'sides'}
				Ala küljed ei tohi ristuda.
			{:else if refusal === 'border'}
				Joon ei tohi piiri ületada.
			{:else if map.canEndAlongOutline}
				{verb} järgmist punkti. Lõpeta samal piiril, et sulgeda ala piiri mööda.
			{:else if map.canCloseArea}
				{verb} järgmist punkti või lõpeta ala esimesel punktil.
			{:else if map.areaPoints.length > 0}
				{verb} järgmist punkti.
			{:else if map.canStartArea}
				{verb} kaardil ala esimest punkti.
			{:else}
				Kõige rohkem {MAX_AREAS} pindala. Uue jaoks eemalda mõni.
			{/if}
		</p>
		{#if drawingArea}
			<div class="flex gap-1.5">
				{@render touchGps()}
				<button
					type="button"
					onclick={undoAreaPoint}
					title="Eemalda viimane punkt (Backspace)"
					class={button}
				>
					Võta tagasi
				</button>
				<button
					type="button"
					onclick={cancelArea}
					title="Loobu alast (Esc)"
					class={[button, cancelColor]}
				>
					Katkesta
				</button>
			</div>
		{/if}
	{/if}
	{#if !drawingButtons}
		{@render touchGps()}
	{/if}
	<!-- A note isn't tied to an outline (spec 14 §2). -->
	{#if map.tool !== 'select' && map.tool !== 'note'}
		<label
			class={['flex items-center gap-2', touch && 'min-h-10']}
			title="Alt-klahvi all hoides punkt ei haaku."
		>
			<input
				type="checkbox"
				bind:checked={map.snapping}
				class={[CHECKBOX_CLASS, touch && 'size-5!']}
			/>
			Haaku piiridele
		</label>
	{/if}
	{#if map.toolSwitch && map.recording}
		<div
			class="flex flex-col gap-1 rounded-md bg-white p-1.5 ring-1 ring-red-200 ring-inset"
			role="group"
			aria-labelledby="tool-switch-question"
			data-question
		>
			<p id="tool-switch-question" class="font-semibold text-stone-900" aria-live="polite">
				Rada on pooleli. Lõpeta see enne?
			</p>
			<div class="flex flex-wrap gap-1.5">
				<button
					type="button"
					onclick={() => map.finishTrackAndSwitch()}
					disabled={!map.canFinishLine}
					title={map.canFinishLine ? undefined : 'Rajal on alles üks punkt.'}
					class={[questionButton, 'disabled:text-stone-400 disabled:hover:bg-white']}
				>
					Lõpeta rada
				</button>
				<button
					type="button"
					onclick={() => map.cancelTrackAndSwitch()}
					class={[questionButton, cancelColor]}
				>
					Katkesta rada
				</button>
				<button type="button" onclick={() => map.keepTrack()} class={questionButton}>
					Tagasi
				</button>
			</div>
		</div>
	{/if}
	{#if gps && measuring}
		<GpsControls
			{gps}
			{map}
			{busy}
			{touch}
			{ontap}
			{onstart}
			onanswer={(result) => {
				refusal = result === 'sides' || result === 'border' ? result : null;
			}}
		/>
	{/if}
	{#if totalMeasured > 1}
		<button
			type="button"
			onclick={() => map.clearMeasurements()}
			class={[
				'self-start rounded px-1 text-stone-600 underline transition-colors hover:bg-white hover:text-stone-900',
				FOCUS_CLASS,
				touch && 'min-h-10'
			]}
		>
			Eemalda kõik
		</button>
	{/if}
	{#if map.measurementsSaveError}
		<p class={[textWidth, 'text-red-700']} aria-live="polite">{map.measurementsSaveError}</p>
	{/if}
</div>
