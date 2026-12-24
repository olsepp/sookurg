<script lang="ts">
	/**
	 * The "GPS" toggle (spec 15 §6): the measuring tools take points at the phone's position.
	 * Locked on while a track records (spec 16 §5.9).
	 */
	import type { GpsTracker } from '#lib/map/gps.svelte.js';
	import { MSG_INSECURE } from '#lib/map/locate.svelte.js';
	import { MSG_FINISH_TRACK, type MapState } from '#lib/map/state.svelte.js';

	interface Props {
		gps: GpsTracker;
		map: MapState;
		/** For a thumb (40 px high); a tap while it is locked calls `onlocked`, to say why. */
		touch?: boolean;
		onlocked?: () => void;
	}

	let { gps, map, touch = false, onlocked = () => {} }: Props = $props();

	/** On from the tap, so the screen lock may start; the dot comes on with it. */
	function toggle() {
		if (map.recording) {
			onlocked();
			return;
		}
		const on = !map.gpsMode;
		if (!map.setGpsMode(on)) return;
		gps.want('measure', on);
		if (on) gps.want('map', true);
	}
</script>

<button
	type="button"
	onclick={toggle}
	disabled={!gps.secure || (map.recording && !touch)}
	aria-disabled={touch && map.recording ? true : undefined}
	aria-pressed={map.gpsMode}
	title={!gps.secure ? MSG_INSECURE : map.recording ? MSG_FINISH_TRACK : 'Punktid asukohast'}
	class={[
		'flex items-center gap-1.5 self-start font-medium shadow-xs ring-1 transition-colors ring-inset focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-emerald-700 disabled:cursor-not-allowed',
		touch ? 'min-h-10 rounded-lg px-3.5' : 'rounded-md px-2 py-0.5',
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
