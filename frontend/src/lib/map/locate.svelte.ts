/**
 * "Kus ma olen?" (spec 15 §5.2): wait for a good enough fix, find the cadastral units at or
 * near it, and open the one the user picks. `LocateButton` renders it and passes the tracker's
 * news on (`update()`), so this class needs no effect of its own.
 */
import type { OpenKind } from '../chat/types';
import { errorMessage } from '../http';
import type { NearUnit, UnitsNear } from './api';
import type { GpsTracker } from './gps.svelte';
import type { LonLat } from './measure';
import { type Fix, LOOKUP_ACCURACY, MAX_FIX_AGE } from './track';

/** How long the lookup waits for a fix within `LOOKUP_ACCURACY` before taking the best one. */
export const LOOKUP_WAIT_MS = 15_000;

export const MSG_DENIED = 'Asukoha luba puudub. Luba see brauseri seadetes.';
export const MSG_UNAVAILABLE = 'Asukohta ei õnnestu leida.';
export const MSG_INSECURE = 'Asukoht vajab turvalist (HTTPS) ühendust.';
export const MSG_NOTHING_NEAR = '50 m raadiuses ei ole ühtki katastriüksust.';

export type LocatePhase = 'idle' | 'waiting' | 'searching' | 'result' | 'error';

export type FetchUnitsNear = (point: LonLat, signal?: AbortSignal) => Promise<UnitsNear>;

/** `ChatStore.openOnMap`: null when the map opened, else the text to show. */
export type OpenOnMap = (request: {
	kind: OpenKind;
	cadastralId: string;
}) => Promise<string | null>;

export interface LocateDeps {
	gps: Pick<GpsTracker, 'want' | 'wants' | 'fix' | 'status'>;
	fetchUnitsNear: FetchUnitsNear;
	openOnMap: OpenOnMap;
	now?: () => number;
	/** Runs `fn` after `ms`; returns the cancel. Tests pass a fake. */
	schedule?: (fn: () => void, ms: number) => () => void;
}

const defaultSchedule = (fn: () => void, ms: number) => {
	const id = setTimeout(fn, ms);
	return () => clearTimeout(id);
};

export class LocateLookup {
	phase = $state<LocatePhase>('idle');
	/** The best fresh fix while waiting (its accuracy is shown). */
	best = $state.raw<Fix | null>(null);
	/** The accuracy of the fix searched with, when it was worse than `LOOKUP_ACCURACY`. */
	imprecise = $state<number | null>(null);
	units = $state.raw<NearUnit[]>([]);
	/** The picked unit: the one the position is in, until the user taps another. */
	selectedId = $state<string | null>(null);
	/** The error of phase `error`, or of a failed opening (shown with the result). */
	error = $state<string | null>(null);
	/** The opening on its way ("Ava …" shows a spinner). */
	opening = $state<OpenKind | null>(null);

	#deps: Required<LocateDeps>;
	#timedOut = false;
	#cancelTimer: (() => void) | null = null;
	#abort: AbortController | null = null;
	/** Bumped by every start and cancel, so a late answer or opening is dropped. */
	#run = 0;

	constructor(deps: LocateDeps) {
		this.#deps = { now: Date.now, schedule: defaultSchedule, ...deps };
	}

	get open(): boolean {
		return this.phase !== 'idle';
	}

	/** The unit the position is in, if any. */
	get inside(): NearUnit | null {
		return this.units.find((unit) => unit.inside) ?? null;
	}

	/** The units near the position but not containing it ("Lähedal:"). */
	get nearby(): NearUnit[] {
		return this.units.filter((unit) => !unit.inside);
	}

	get selected(): NearUnit | null {
		return this.units.find((unit) => unit.cadastral_id === this.selectedId) ?? null;
	}

	/** The tap on "Kus ma olen?": turns the position on and waits for a fix. */
	start(): void {
		this.#stop();
		this.#run++;
		this.phase = 'waiting';
		this.best = null;
		this.imprecise = null;
		this.units = [];
		this.selectedId = null;
		this.error = null;
		this.opening = null;
		this.#timedOut = false;
		this.#deps.gps.want('lookup', true);
		this.#cancelTimer = this.#deps.schedule(() => {
			this.#cancelTimer = null;
			this.#timedOut = true;
			this.update();
		}, LOOKUP_WAIT_MS);
		this.update();
	}

	/** "Loobu" or Escape: stops waiting and searching, and closes the box. */
	cancel(): void {
		this.#stop();
		this.#run++;
		this.phase = 'idle';
		this.opening = null;
	}

	select(cadastralId: string): void {
		this.selectedId = cadastralId;
		this.error = null;
	}

	/** The tracker has a new fix or status: search once the fix is good enough. */
	update(): void {
		if (this.phase !== 'waiting') return;
		const { gps } = this.#deps;
		if (gps.status === 'denied') return this.#fail(MSG_DENIED);
		if (gps.status === 'insecure') return this.#fail(MSG_INSECURE);
		const fix = gps.fix;
		const now = this.#deps.now();
		const fresh = (f: Fix | null) => f !== null && now - f.time <= MAX_FIX_AGE;
		if (fresh(fix) && (!fresh(this.best) || fix!.accuracy <= this.best!.accuracy)) {
			this.best = fix;
		}
		const best = fresh(this.best) ? this.best! : null;
		if (best && best.accuracy <= LOOKUP_ACCURACY) void this.#search(best);
		else if (this.#timedOut && best) void this.#search(best);
		else if (this.#timedOut && gps.status === 'unavailable') this.#fail(MSG_UNAVAILABLE);
		// Else wait on: for a better fix, or (after the 15 s) for the first one.
	}

	/** "Ava kogu kinnistu" / "Ava katastriüksus" for the picked unit. True when the map opened. */
	async openSelected(kind: OpenKind): Promise<boolean> {
		const unit = this.selected;
		if (!unit || this.opening) return false;
		const run = this.#run;
		this.opening = kind;
		this.error = null;
		// The dot on the map (spec 15 §8), turned on in the tap itself: the screen lock's
		// fallback can only start from a tap (§4.3). Off again if the opening fails.
		const { gps } = this.#deps;
		const positionWasOn = gps.wants('map');
		gps.want('map', true);
		const error = await this.#deps.openOnMap({ kind, cadastralId: unit.cadastral_id });
		if (error !== null && !positionWasOn) gps.want('map', false);
		if (run !== this.#run) return false; // cancelled meanwhile
		this.opening = null;
		if (error !== null) {
			this.error = error;
			return false;
		}
		this.phase = 'idle';
		return true;
	}

	async #search(fix: Fix): Promise<void> {
		this.#stop();
		const run = this.#run;
		this.phase = 'searching';
		this.imprecise = fix.accuracy > LOOKUP_ACCURACY ? Math.round(fix.accuracy) : null;
		const abort = new AbortController();
		this.#abort = abort;
		try {
			const answer = await this.#deps.fetchUnitsNear(fix.point, abort.signal);
			if (run !== this.#run) return;
			this.units = answer.units;
			this.selectedId = answer.units.find((unit) => unit.inside)?.cadastral_id ?? null;
			this.phase = 'result';
		} catch (error) {
			if (run !== this.#run) return;
			this.#fail(errorMessage(error));
		} finally {
			if (this.#abort === abort) this.#abort = null;
		}
	}

	#fail(message: string): void {
		this.#stop();
		this.error = message;
		this.phase = 'error';
	}

	/** Stops the timer, the request and the position (for the lookup; others may still want it). */
	#stop(): void {
		this.#cancelTimer?.();
		this.#cancelTimer = null;
		this.#abort?.abort();
		this.#abort = null;
		this.#deps.gps.want('lookup', false);
	}
}
