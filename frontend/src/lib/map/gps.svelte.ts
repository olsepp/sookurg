/**
 * The phone's position (spec 15 §4.1): one watch shared by whoever wants it (the map's dot,
 * GPS mode in the measuring tools, the location lookup), the status the UI shows, and the
 * screen kept on while the map or the measuring tools use the position. It knows nothing
 * about the map or the tools: `MapPanel` passes its fixes on.
 */
import type { Fix } from './track';
import { createScreenLock, type ScreenLock, type ScreenLockKind } from './wake';

export type { Fix } from './track';

export type GpsStatus = 'off' | 'starting' | 'on' | 'denied' | 'unavailable' | 'insecure';

/** Who wants the position: the map's dot, GPS mode in the measuring tools, the lookup. */
export type GpsReason = 'map' | 'measure' | 'lookup';

/** The reasons that keep the screen on (not a lookup alone). */
const SCREEN_REASONS: readonly GpsReason[] = ['map', 'measure'];

export const WATCH_OPTIONS: PositionOptions = {
	enableHighAccuracy: true,
	maximumAge: 0,
	timeout: 20_000
};

/** `GeolocationPositionError` codes (the class isn't there in node). */
const PERMISSION_DENIED = 1;

export interface GpsDeps {
	/** Defaults to `navigator.geolocation`; null when the browser has none. */
	geolocation?: Pick<Geolocation, 'watchPosition' | 'clearWatch'> | null;
	/** Defaults to `window.isSecureContext`. */
	secure?: boolean;
	screenLock?: ScreenLock;
	/** A fix's time (ms): when it arrived, not the device's GPS clock, which may be off. */
	now?: () => number;
}

export class GpsTracker {
	status = $state<GpsStatus>('off');
	/** The newest fix, or null before the first one and after the watch stops. */
	fix = $state.raw<Fix | null>(null);
	/** How the screen is kept on now (`'none'` while it needn't be, or when nothing works). */
	screenLock = $state<ScreenLockKind>('none');

	/** Whether the browser has the geolocation API at all. */
	readonly supported: boolean;
	/** Whether the page may use it (HTTPS or localhost). */
	readonly secure: boolean;

	#reasons = $state<Record<GpsReason, boolean>>({ map: false, measure: false, lookup: false });
	#geolocation: Pick<Geolocation, 'watchPosition' | 'clearWatch'> | null;
	#lock: ScreenLock;
	#now: () => number;
	#watchId: number | null = null;
	#lockWanted = false;
	/** `'map'` was on when the map panel closed. */
	#mapOnReopen = false;

	constructor(deps: GpsDeps = {}) {
		this.#geolocation =
			deps.geolocation !== undefined
				? deps.geolocation
				: typeof navigator === 'undefined'
					? null
					: (navigator.geolocation ?? null);
		this.secure = deps.secure ?? (typeof window !== 'undefined' && window.isSecureContext);
		this.supported = this.#geolocation !== null;
		this.#lock = deps.screenLock ?? createScreenLock();
		this.#lock.onchange = (kind) => {
			this.screenLock = kind;
		};
		this.#now = deps.now ?? Date.now;
		this.status = this.#idleStatus();
	}

	/** Whether `reason` wants the position now (e.g. "Minu asukoht" pressed). */
	wants(reason: GpsReason): boolean {
		return this.#reasons[reason];
	}

	/** Whether anyone wants the position. */
	get active(): boolean {
		return this.#reasons.map || this.#reasons.measure || this.#reasons.lookup;
	}

	/**
	 * Turns one reason on or off. Call it straight from a tap handler: turning on `'map'` or
	 * `'measure'` asks for the screen lock in this same call, which the fallback needs.
	 */
	want(reason: GpsReason, on: boolean): void {
		if (this.#reasons[reason] === on) return;
		this.#reasons[reason] = on;
		// Turning a reason on starts the watch, or tries again after a refusal (a new tap by
		// the user); turning one off stops it only when no one else wants it.
		if (on) this.#startWatch();
		else if (!this.active) this.#stopWatch();
		this.#updateLock();
	}

	/**
	 * The map panel closes (spec 15 §8): the dot and GPS mode let go of the position, and the
	 * dot comes back with `mapOpened()` if it was on.
	 */
	mapClosed(): void {
		this.#mapOnReopen = this.#reasons.map;
		this.want('map', false);
		this.want('measure', false);
	}

	/** The map panel opens: the dot again if it was on when the panel closed. */
	mapOpened(): void {
		if (!this.#mapOnReopen) return;
		this.#mapOnReopen = false;
		this.want('map', true);
	}

	/** Turns every reason off (leaving the page). */
	stop(): void {
		this.#mapOnReopen = false;
		this.#reasons = { map: false, measure: false, lookup: false };
		this.#stopWatch();
		this.#updateLock();
	}

	#updateLock(): void {
		const usable = this.secure && this.#geolocation !== null;
		const lock = usable && SCREEN_REASONS.some((reason) => this.#reasons[reason]);
		if (lock && !this.#lockWanted) {
			this.#lockWanted = true;
			void this.#lock.acquire();
		} else if (!lock && this.#lockWanted) {
			this.#lockWanted = false;
			this.#lock.release();
		}
	}

	#idleStatus(): GpsStatus {
		if (!this.secure) return 'insecure';
		if (!this.#geolocation) return 'unavailable';
		return 'off';
	}

	#startWatch(): void {
		if (this.#watchId !== null || !this.#geolocation || !this.secure) return;
		this.status = 'starting';
		const geolocation = this.#geolocation;
		const id = geolocation.watchPosition(
			(position) => {
				if (this.#watchId !== id) return;
				this.fix = {
					point: [position.coords.longitude, position.coords.latitude],
					accuracy: position.coords.accuracy,
					time: this.#now()
				};
				this.status = 'on';
			},
			(error) => {
				if (this.#watchId !== id) return;
				if (error.code === PERMISSION_DENIED) {
					// No more fixes will come; watching again needs another try by the user.
					geolocation.clearWatch(id);
					this.#watchId = null;
					this.status = 'denied';
				} else {
					// POSITION_UNAVAILABLE or TIMEOUT: the watch goes on, and the next fix sets 'on'.
					this.status = 'unavailable';
				}
			},
			WATCH_OPTIONS
		);
		this.#watchId = id;
	}

	#stopWatch(): void {
		if (this.#watchId !== null) {
			this.#geolocation?.clearWatch(this.#watchId);
			this.#watchId = null;
		}
		this.fix = null;
		this.status = this.#idleStatus();
	}
}
