<script lang="ts">
	/**
	 * The phone's measuring controls at the bottom of the map (spec 16 §5): the bar (one row:
	 * the status and the main buttons), the sheet (the same row with the whole "Mõõtmine" box
	 * under it) and the pill (hidden: one number in the tool bar's row). What the row says is
	 * decided in `lib/map/bar.ts`. The panel owns `sheetState`: questions, Escape and a tool
	 * pick change it too.
	 */
	import { tick, untrack, type Snippet } from 'svelte';
	import {
		barView,
		goodFix,
		openQuestion,
		pillView,
		type BarButton,
		type BarMark,
		type SheetState
	} from '#lib/map/bar.js';
	import { FOCUS_CLASS } from '#lib/map/classes.js';
	import { startBlocked, tapBlocked } from '#lib/map/gps-buttons.js';
	import type { GpsTracker } from '#lib/map/gps.svelte.js';
	import type { LonLat } from '#lib/map/measure.js';
	import type { MapState } from '#lib/map/state.svelte.js';
	import { smoothFade, smoothSlide } from '#lib/motion.js';

	interface Props {
		map: MapState;
		gps?: GpsTracker;
		sheetState: SheetState;
		/** For a fix's age: the panel's clock. */
		now: number;
		/** The length of the line being drawn (metres). */
		meters: number;
		busy?: boolean;
		refusal?: 'sides' | 'border' | null;
		/** A locked control was just tapped: the bar says why. */
		locked?: boolean;
		/** The length of the track just finished, while "Salvestatud" shows. */
		saved?: number | null;
		/** The sheet's largest height (px); 0 while the map isn't measured yet: no limit. */
		maxHeight: number;
		/** The sheet's content: `MeasureBox` with `touch`. */
		children: Snippet;
		/** "Lisa punkt": what a click at `point` would do. */
		ontap: (point: LonLat) => void;
		/** "Alusta" started a track. */
		onstart: () => void;
		undoAreaPoint: () => void;
		/**
		 * How much of the map's bottom (px) the bar or the open sheet covers, on every change: each
		 * frame while it slides, 0 once it is gone. The pill covers none: it floats over the map.
		 */
		onheight: (height: number) => void;
	}

	let {
		map,
		gps,
		sheetState = $bindable(),
		now,
		meters,
		busy = false,
		refusal = null,
		locked = false,
		saved = null,
		maxHeight,
		children,
		ontap,
		onstart,
		undoAreaPoint,
		onheight
	}: Props = $props();

	const question = $derived(openQuestion(map));
	/** The question must be answered: the sheet can't be closed. */
	const blocking = $derived(question !== null && question !== 'start');
	const view = $derived(
		barView({
			map,
			gps,
			now,
			meters,
			busy,
			refusal,
			locked,
			saved,
			questionHidden: question === 'start' && sheetState !== 'sheet'
		})
	);
	const pill = $derived(pillView(map, meters));
	const good = $derived(goodFix(gps, now));

	/** Why a button can't be pressed now; null when it can. */
	function blocked(button: BarButton): string | null {
		if (button === 'tap') return tapBlocked(map, good);
		if (button === 'start') return startBlocked(map, { status: gps?.status ?? 'off', good, busy });
		if (button === 'finish' && !map.canFinishLine) {
			return map.recording ? 'Kõnni veel veidi.' : 'Lisa veel üks punkt.';
		}
		return null;
	}

	function press(button: BarButton) {
		if (blocked(button) !== null) return;
		if (button === 'tap') {
			if (gps?.fix) ontap(gps.fix.point);
		} else if (button === 'start') {
			if (gps?.fix && map.startTrack(gps.fix.point)) onstart();
		} else if (button === 'pause') map.pauseTrack();
		else if (button === 'resume') map.resumeTrack();
		else if (button === 'finish') map.finishLine();
		else if (map.tool === 'area') undoAreaPoint();
		else map.undoLinePoint();
	}

	// A new warning brings the bar back from the pill. Not the reminder of a hidden question:
	// hiding it leads to the bar already.
	let lastWarning: string | null = null;
	$effect(() => {
		const { warning } = view;
		untrack(() => {
			const news = warning !== null && warning !== 'question' && warning !== lastWarning;
			if (news && sheetState === 'pill') sheetState = 'bar';
			lastWarning = warning;
		});
	});

	let scroller = $state<HTMLElement | null>(null);
	let scrollerHeight = $state(0);
	let contentHeight = $state(0);

	// The sheet opens scrolled to its question.
	$effect(() => {
		if (question === null || !scroller) return;
		const body = scroller;
		void tick().then(() => {
			const asked = body.querySelector('[data-question]');
			if (!asked) return;
			body.scrollTop += asked.getBoundingClientRect().top - body.getBoundingClientRect().top - 12;
		});
	});

	/** The bar with the open sheet; null while the pill shows. */
	let section: HTMLElement | null = null;

	function report() {
		if (section) onheight(section.getBoundingClientRect().height);
	}

	/** Attachment: reports the section's height until it is gone (also as it slides shut). */
	function reportHeight(node: HTMLElement) {
		section = node;
		report();
		const observer = new ResizeObserver(report);
		observer.observe(node, { box: 'border-box' });
		return () => {
			observer.disconnect();
			section = null;
			onheight(0);
		};
	}

	/** Resolves once the bar and the sheet have stopped sliding and their height is reported. */
	export async function settled(): Promise<void> {
		await tick();
		await new Promise(requestAnimationFrame); // a transition that this started has begun
		for (;;) {
			// Not the subtree: the recording dot's pulse never ends.
			const sliding = [section, scroller]
				.flatMap((node) => node?.getAnimations() ?? [])
				.filter((animation) => animation.playState === 'running');
			if (sliding.length === 0) break;
			// Cancelled when it turns back midway.
			await Promise.allSettled(sliding.map((animation) => animation.finished));
			await new Promise(requestAnimationFrame); // a transition starts its next step by then
		}
		report();
	}

	let toggleButton = $state<HTMLElement | null>(null);

	/** The focus on ⌃ / ⌄, when what had it is gone. */
	export function focusToggle(): void {
		toggleButton?.focus();
	}

	function toggleSheet() {
		sheetState = sheetState === 'sheet' ? 'bar' : 'sheet';
	}

	async function showBar() {
		sheetState = 'bar';
		await tick();
		focusToggle();
	}

	/** How far (px) a finger goes up or down for a swipe. */
	const SWIPE = 24;
	let swipe: { id: number; x: number; y: number } | null = null;
	/** The press that has just ended was a swipe, not a click on the button under it. */
	let swiped = false;

	function swipeStart(event: PointerEvent) {
		swiped = false;
		if (event.isPrimary) swipe = { id: event.pointerId, x: event.clientX, y: event.clientY };
	}

	function swipeEnd(event: PointerEvent) {
		if (swipe?.id !== event.pointerId) return;
		const [dx, dy] = [event.clientX - swipe.x, event.clientY - swipe.y];
		swipe = null;
		if (Math.abs(dy) < SWIPE || Math.abs(dy) < Math.abs(dx)) return;
		swiped = true;
		if (blocking) return;
		if (dy < 0) sheetState = sheetState === 'pill' ? 'bar' : 'sheet';
		else if (sheetState !== 'pill') sheetState = sheetState === 'sheet' ? 'bar' : 'pill';
	}

	/** A mouse still clicks the button it was dragged on. `detail` 0: from the keyboard. */
	function swipeClick(event: MouseEvent) {
		if (swiped && event.detail > 0) {
			event.preventDefault();
			event.stopPropagation();
		}
		swiped = false;
	}

	const LINE_COLORS = {
		plain: 'text-stone-600',
		amber: 'text-amber-800',
		red: 'text-red-700',
		saved: 'font-semibold text-emerald-800'
	};
	const BAR_COLORS = {
		plain: 'border-transparent bg-white',
		recording: 'border-red-500 bg-red-50',
		paused: 'border-amber-500 bg-amber-50'
	};
	const PILL_COLORS = {
		plain: 'bg-white text-stone-900 ring-stone-900/10',
		recording: 'bg-red-600 text-white ring-red-700',
		paused: 'bg-amber-400 text-amber-950 ring-amber-500'
	};
	const BUTTON = `grid h-11 shrink-0 place-items-center rounded-lg font-semibold whitespace-nowrap transition-colors disabled:pointer-events-none disabled:bg-stone-200 disabled:text-stone-500 ${FOCUS_CLASS}`;
	const ICON_BUTTON = `${BUTTON} w-11 bg-stone-900/5 text-stone-800 hover:bg-stone-900/10`;
</script>

{#snippet sign(mark: BarMark)}
	{#if mark === 'paused'}
		<svg viewBox="0 0 10 10" fill="currentColor" class="size-3 shrink-0" aria-hidden="true">
			<path d="M1 0h3v10H1zM6 0h3v10H6z" />
		</svg>
	{:else}
		<span class="relative flex size-2.5 shrink-0" aria-hidden="true">
			{#if mark === 'recording'}
				<span class="absolute inset-0 rounded-full bg-current opacity-75 motion-safe:animate-ping"
				></span>
			{/if}
			<span class="relative size-2.5 rounded-full bg-current"></span>
		</span>
	{/if}
{/snippet}

{#snippet icon(path: 'undo' | 'pause' | 'resume' | 'up' | 'down', size = 'size-5')}
	{@const solid = path === 'pause' || path === 'resume'}
	<svg
		viewBox="0 0 24 24"
		fill={solid ? 'currentColor' : 'none'}
		stroke={solid ? 'none' : 'currentColor'}
		stroke-width="2"
		stroke-linecap="round"
		stroke-linejoin="round"
		class={size}
		aria-hidden="true"
	>
		{#if path === 'undo'}
			<path d="M9 14 4 9l5-5" />
			<path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
		{:else if path === 'pause'}
			<rect x="6.5" y="5" width="3.5" height="14" rx="1" />
			<rect x="14" y="5" width="3.5" height="14" rx="1" />
		{:else if path === 'resume'}
			<path d="M8 5.2v13.6a.8.8 0 0 0 1.2.7l11-6.8a.8.8 0 0 0 0-1.4l-11-6.8a.8.8 0 0 0-1.2.7Z" />
		{:else}
			<path d={path === 'up' ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6'} />
		{/if}
	</svg>
{/snippet}

{#snippet barButton(button: BarButton)}
	{@const reason = blocked(button)}
	{#if button === 'undo' || button === 'pause' || button === 'resume'}
		{@const name = { undo: 'Võta tagasi', pause: 'Peata', resume: 'Jätka' }[button]}
		<button
			type="button"
			onclick={() => press(button)}
			aria-label={name}
			title={name}
			class={ICON_BUTTON}
		>
			{@render icon(button)}
		</button>
	{:else if button === 'start'}
		<button
			type="button"
			onclick={() => press(button)}
			disabled={reason !== null}
			title={reason ?? 'Alusta rada sinu asukohast'}
			class={[
				BUTTON,
				'h-12! grid-flow-col gap-2 rounded-xl bg-red-600 px-5.5 text-base text-white hover:bg-red-700'
			]}
		>
			<span class="size-2.5 rounded-full bg-current" aria-hidden="true"></span>
			Alusta
		</button>
	{:else}
		<button
			type="button"
			onclick={() => press(button)}
			disabled={reason !== null}
			title={reason ?? (button === 'tap' ? 'Lisa punkt sinu asukohta' : 'Lõpeta joon')}
			class={[
				BUTTON,
				'px-2.5 text-sm text-white',
				button === 'tap' ? 'bg-blue-600 hover:bg-blue-700' : 'bg-stone-900 hover:bg-stone-700'
			]}
		>
			{button === 'tap' ? 'Lisa punkt' : 'Lõpeta'}
		</button>
	{/if}
{/snippet}

{#if sheetState === 'pill'}
	<!-- In the tool bar's row, beside it. -->
	<button
		type="button"
		in:smoothFade
		onclick={showBar}
		onpointerdown={swipeStart}
		onpointerup={swipeEnd}
		onpointercancel={() => (swipe = null)}
		aria-label={pill.label}
		title="Näita mõõtmist"
		data-testid={map.recording ? 'track-banner' : undefined}
		class={[
			'pointer-events-auto absolute right-3 bottom-7.5 flex h-12 max-w-[calc(100%-13.5rem)] touch-none items-center gap-2 rounded-full pr-3 pl-4 text-[0.9375rem] font-bold shadow-lg ring-1 shadow-stone-900/20 select-none',
			PILL_COLORS[pill.tone],
			FOCUS_CLASS
		]}
	>
		{#if pill.mark}{@render sign(pill.mark)}{/if}
		<span class="truncate tabular-nums">{pill.main}</span>
		{@render icon('up', 'size-4.5 shrink-0 opacity-70')}
	</button>
{:else}
	<section
		{@attach reportHeight}
		data-measure-bar
		transition:smoothSlide
		aria-label="Mõõtmine"
		style:max-height={maxHeight > 0 ? `${maxHeight}px` : undefined}
		class={[
			'pointer-events-auto flex w-full shrink-0 flex-col rounded-t-[1.125rem] border-t-2 text-stone-700 shadow-[0_-4px_18px_rgba(28,25,23,0.14)] transition-colors',
			BAR_COLORS[view.tone]
		]}
	>
		<!-- The swipes: `touch-none`, or the browser takes them (and one down can reload the
		     page). The buttons do the same without swiping. -->
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div
			onpointerdown={swipeStart}
			onpointerup={swipeEnd}
			onpointercancel={() => (swipe = null)}
			onclickcapture={swipeClick}
			class={[
				'shrink-0 touch-none px-3 pt-1.5 select-none',
				sheetState === 'bar' && 'pb-[max(12px,env(safe-area-inset-bottom))]'
			]}
			data-testid="bar-row"
		>
			<div class="mx-auto mb-2 h-1 w-9 rounded-full bg-stone-300" aria-hidden="true"></div>
			<div
				class={[
					'flex items-center gap-1',
					map.tool === 'select' && view.lines.length === 0 ? 'h-11' : 'h-13'
				]}
			>
				<div
					role="status"
					data-testid={map.recording ? 'track-banner' : undefined}
					class="flex min-w-0 flex-1 flex-col pr-1"
				>
					<span class="flex items-center gap-1.5 text-base leading-5 font-bold text-stone-900">
						{#if view.mark}
							<span
								class={{
									recording: 'text-red-600',
									paused: 'text-amber-700',
									ended: 'text-stone-400'
								}[view.mark]}
							>
								{@render sign(view.mark)}
							</span>
						{/if}
						<span class="truncate tabular-nums">{view.main}</span>
					</span>
					{#each view.lines as line, i (i)}
						<span
							class={[
								'text-xs leading-3.5',
								view.lines.length > 1 ? 'truncate' : 'line-clamp-2',
								LINE_COLORS[line.tone]
							]}
						>
							<!-- The space: a screen reader reads the lines as one text. -->
							{` ${line.text}`}
						</span>
					{/each}
				</div>
				{#each view.buttons as button (button)}
					{@render barButton(button)}
				{/each}
				{#if !blocking}
					{@const open = sheetState === 'sheet'}
					<button
						type="button"
						bind:this={toggleButton}
						onclick={toggleSheet}
						aria-expanded={open}
						aria-label={open ? 'Peida' : 'Näita kõike'}
						title={open ? 'Peida' : 'Näita kõike'}
						class={ICON_BUTTON}
					>
						{@render icon(open ? 'down' : 'up')}
					</button>
				{/if}
			</div>
		</div>
		{#if sheetState === 'sheet'}
			<!-- With nothing to scroll, a swipe here would be the browser's (`touch-none`). -->
			<div
				bind:this={scroller}
				bind:clientHeight={scrollerHeight}
				transition:smoothSlide
				class={[
					'mt-2 min-h-0 overflow-y-auto overscroll-contain border-t border-stone-900/10',
					contentHeight <= scrollerHeight && 'touch-none'
				]}
				data-testid="sheet"
			>
				<div
					bind:offsetHeight={contentHeight}
					class="px-3 pt-2.5 pb-[max(12px,env(safe-area-inset-bottom))]"
				>
					{@render children()}
				</div>
			</div>
		{/if}
	</section>
{/if}
