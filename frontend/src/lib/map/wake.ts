/**
 * Keeping the phone's screen on while measuring on foot (spec 15 §4.3): the Screen Wake Lock
 * API first, the `nosleep.js` package (a tiny muted looping video) when that is missing or
 * refused, and nothing when both fail. The browser drops a native lock when the page is
 * hidden, so it is asked for again when the page is visible and still wants it.
 *
 * Note: `nosleep.js` 0.12 uses `navigator.wakeLock` itself whenever it exists, and plays its
 * video only when the API is missing. So when the native API exists but refuses, the
 * fallback asks it again and usually ends in `'none'`.
 */

export type ScreenLockKind = 'native' | 'fallback' | 'none';

export interface ScreenLock {
	/** Keep the screen on. Must be called from a user's tap the first time (the fallback needs it). */
	acquire(): Promise<boolean>;
	release(): void;
	/** Which way holds it now. */
	readonly kind: ScreenLockKind;
	/** Called whenever `kind` changes (`GpsTracker` mirrors it into its state). */
	onchange: ((kind: ScreenLockKind) => void) | null;
}

/** What is used of a `WakeLockSentinel`. */
export interface WakeSentinel {
	readonly released: boolean;
	release(): Promise<void>;
}

/** What is used of a `NoSleep` instance. */
export interface NoSleepLike {
	readonly isEnabled: boolean;
	enable(): Promise<unknown>;
	disable(): void;
}

export interface ScreenLockDeps {
	/** Defaults to the browser's `navigator`. */
	navigator?: { wakeLock?: { request(type: 'screen'): Promise<WakeSentinel> } };
	/** Defaults to the browser's `document`. */
	document?: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;
	/** Makes a `NoSleep`; defaults to a lazy import, so it isn't in the main bundle. */
	loadNoSleep?: () => Promise<NoSleepLike>;
}

async function importNoSleep(): Promise<NoSleepLike> {
	const { default: NoSleep } = await import('nosleep.js');
	return new NoSleep();
}

export function createScreenLock(deps: ScreenLockDeps = {}): ScreenLock {
	return new BrowserScreenLock(deps);
}

class BrowserScreenLock implements ScreenLock {
	onchange: ((kind: ScreenLockKind) => void) | null = null;

	#navigator: ScreenLockDeps['navigator'];
	#document: ScreenLockDeps['document'];
	#loadNoSleep: () => Promise<NoSleepLike>;

	#kind: ScreenLockKind = 'none';
	#wanted = false;
	/** Counts `release()` calls, so a request still in flight knows it is no longer wanted. */
	#generation = 0;
	#sentinel: WakeSentinel | null = null;
	#noSleep: Promise<NoSleepLike> | null = null;
	/** The request in flight, so a second `acquire()` waits for it instead of asking twice. */
	#taking: Promise<boolean> | null = null;

	constructor(deps: ScreenLockDeps) {
		this.#navigator = deps.navigator ?? (typeof navigator === 'undefined' ? {} : navigator);
		this.#document = deps.document ?? (typeof document === 'undefined' ? undefined : document);
		this.#loadNoSleep = deps.loadNoSleep ?? importNoSleep;
	}

	get kind(): ScreenLockKind {
		return this.#kind;
	}

	acquire(): Promise<boolean> {
		if (!this.#wanted) {
			this.#wanted = true;
			this.#document?.addEventListener('visibilitychange', this.#onVisibility);
		}
		if (this.#held()) return Promise.resolve(true);
		return this.#take();
	}

	release(): void {
		if (!this.#wanted) return;
		this.#wanted = false;
		this.#generation++;
		// A request still in flight lets go of what it gets; a new acquire() asks afresh.
		this.#taking = null;
		this.#document?.removeEventListener('visibilitychange', this.#onVisibility);
		this.#drop();
		this.#setKind('none');
	}

	#held(): boolean {
		if (this.#kind === 'native') return this.#sentinel !== null && !this.#sentinel.released;
		return this.#kind === 'fallback';
	}

	/**
	 * Back on screen: a native lock was dropped by the browser, and the fallback's video may
	 * have been paused, so both are asked for again (playing the video again is harmless).
	 */
	#onVisibility = () => {
		if (!this.#wanted || this.#document?.visibilityState !== 'visible') return;
		if (this.#kind === 'native' && this.#held()) return;
		void this.#take();
	};

	#take(): Promise<boolean> {
		if (this.#taking) return this.#taking;
		const taking = this.#request().finally(() => {
			if (this.#taking === taking) this.#taking = null;
		});
		this.#taking = taking;
		return taking;
	}

	async #request(): Promise<boolean> {
		const generation = this.#generation;
		const stillWanted = () => this.#wanted && generation === this.#generation;
		const wakeLock = this.#navigator?.wakeLock;
		if (wakeLock) {
			try {
				const sentinel = await wakeLock.request('screen');
				if (!stillWanted()) {
					void sentinel.release().catch(() => {});
					return false;
				}
				this.#drop();
				this.#sentinel = sentinel;
				this.#setKind('native');
				return true;
			} catch {
				// Refused (battery saver, a permissions policy, the page not visible): try the fallback.
			}
		}
		try {
			this.#noSleep ??= this.#loadNoSleep();
			const noSleep = await this.#noSleep;
			await noSleep.enable();
			if (!stillWanted()) {
				noSleep.disable();
				return false;
			}
			this.#sentinel = null;
			this.#setKind('fallback');
			return true;
		} catch {
			if (stillWanted()) {
				this.#drop();
				this.#setKind('none');
			}
			return false;
		}
	}

	/** Lets go of whatever holds the screen now. */
	#drop(): void {
		if (this.#sentinel) {
			void this.#sentinel.release().catch(() => {});
			this.#sentinel = null;
		}
		if (this.#kind === 'fallback') {
			void this.#noSleep?.then((noSleep) => noSleep.disable());
		}
	}

	#setKind(kind: ScreenLockKind): void {
		if (kind === this.#kind) return;
		this.#kind = kind;
		this.onchange?.(kind);
	}
}
