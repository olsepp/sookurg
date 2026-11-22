/**
 * `loading`: the scope's layer is being loaded. `empty`: the land has none. `error`: it failed
 * (a tick loads again).
 */
export type LandLayerStatus = 'idle' | 'loading' | 'empty' | 'error';

/** The layer's request for the current scope. */
export type LandRequest<T> = (signal: AbortSignal) => Promise<T>;

/**
 * A layer the map loads by itself for the land of a unit or property scope, with its checkbox:
 * nature protection (spec 08 §8.1) and forest notifications (spec 13 §8.1). It loads once per
 * scope; loading never moves the map, opens the panel or counts as unseen. `MapState` owns one
 * per layer and tells it what to load (`LandRequest`), so it knows nothing of scopes.
 */
export class LandLayer<T extends { features: readonly unknown[] }> {
	/** The scope's features; null until they arrive, and when there are none. */
	data = $state.raw<T | null>(null);
	/** The checkbox. */
	visible = $state(false);
	status = $state<LandLayerStatus>('idle');

	readonly #turnsOn: (data: T) => boolean;
	/** The running request, if any. */
	#request: AbortController | null = null;
	/** This scope's layer was asked for (it loads once per scope). */
	#asked = false;

	/** `turnsOn`: whether an answer ticks the checkbox by itself; never, by default. */
	constructor(turnsOn: (data: T) => boolean = () => false) {
		this.#turnsOn = turnsOn;
	}

	/** Load the scope's layer the first time there is something to load (`request`). */
	loadOnce(request: LandRequest<T> | null): void {
		if (this.#asked || request === null) return;
		this.#asked = true;
		void this.#load(request);
	}

	/**
	 * The checkbox was ticked or unticked. Ticking it after a failed load loads again
	 * (`request`); it does nothing while loading or when the land has none.
	 */
	setVisible(on: boolean, request: LandRequest<T> | null): void {
		if (!on) {
			this.visible = false; // the data stays
			return;
		}
		if (this.status === 'loading' || this.status === 'empty') return;
		if (this.data !== null) {
			this.visible = true;
			return;
		}
		if (request === null) return;
		this.visible = true; // asked for: shown when it arrives
		void this.#load(request);
	}

	/** A scope switch or a new conversation: cancel the request, and nothing stays. */
	reset(): void {
		this.#request?.abort();
		this.#request = null;
		this.#asked = false;
		this.data = null;
		this.visible = false;
		this.status = 'idle';
	}

	async #load(request: LandRequest<T>): Promise<void> {
		const controller = new AbortController();
		this.#request = controller;
		this.status = 'loading';

		let data: T | null = null;
		try {
			data = await request(controller.signal);
		} catch {
			// Handled below: `data` stays null.
		}
		// The scope changed or the conversation was reset: this answer is no longer wanted.
		if (this.#request !== controller) return;
		this.#request = null;

		if (data === null) {
			this.status = 'error';
			this.visible = false;
		} else if (data.features.length === 0) {
			this.status = 'empty';
			this.visible = false;
		} else {
			this.data = data;
			this.status = 'idle';
			if (this.#turnsOn(data)) this.visible = true;
		}
	}
}
