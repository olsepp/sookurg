import type { FeatureCollection, MapEvent, MapLayer } from '../chat/types';
import { fetchStands as fetchStandsFromBackend, type FetchStands } from './api';

/** `loading`: the checkbox request is running. `empty`: the parcel has no stands. */
export type StandsStatus = 'idle' | 'loading' | 'empty' | 'error';

export interface Highlight {
	/** The stand name, e.g. "SJ286-14". */
	name: string;
	/** Its own polygon, so it shows even when the stands are hidden or not loaded. */
	geojson: FeatureCollection;
}

/**
 * What the map panel shows for one conversation: one parcel at a time, optionally its stands
 * and one highlighted stand. Plain state and rules; the components only render it.
 *
 * The chat store feeds it `map` events with `apply()`. Events never open the panel: the user
 * does, with the "Näita kaardil" button.
 */
export class MapState {
	cadastralId = $state<string | null>(null);
	// Raw: the GeoJSON is replaced as a whole and can be large (hundreds of polygons).
	parcel = $state.raw<FeatureCollection | null>(null);
	stands = $state.raw<FeatureCollection | null>(null);
	highlight = $state.raw<Highlight | null>(null);

	/** The "Eraldised" checkbox. */
	standsVisible = $state(false);
	standsStatus = $state<StandsStatus>('idle');

	/** The panel is open. */
	open = $state(false);
	/** The map content changed while the panel was closed. */
	unseen = $state(false);
	/** What the map should zoom to next. The panel zooms once and calls `consumeFit()`. */
	fitTarget = $state<MapLayer | null>(null);

	readonly #fetchStands: FetchStands;
	/** The running checkbox request, if any. */
	#request: AbortController | null = null;

	constructor(fetchStands: FetchStands = fetchStandsFromBackend) {
		this.#fetchStands = fetchStands;
	}

	/** The names of the loaded stands, for the stand links in answers. */
	readonly standNames: ReadonlySet<string> = $derived(
		// Rebuilt when the stands change and never mutated, so a plain Set is enough.
		// eslint-disable-next-line svelte/prefer-svelte-reactivity
		new Set(
			(this.stands?.features ?? [])
				.map((feature) => feature.properties?.stand)
				.filter((name): name is string => typeof name === 'string' && name !== '')
		)
	);

	/** There is something to show, so the "Näita kaardil" button makes sense. */
	get hasContent(): boolean {
		return this.parcel !== null || this.highlight !== null;
	}

	/** Take in a `map` event from the chat stream. */
	apply(event: MapEvent): void {
		if (event.cadastral_id !== this.cadastralId) this.#startParcel(event.cadastral_id);

		if (event.layer === 'parcel') {
			this.parcel = event.geojson;
		} else if (event.layer === 'stands') {
			// The bot listed the stands: the conversation is about them, so show them.
			this.#cancelRequest();
			this.stands = event.geojson;
			this.standsStatus = 'idle';
			this.standsVisible = true;
		} else {
			this.highlight = { name: event.highlight ?? '', geojson: event.geojson };
		}

		this.fitTarget = event.layer;
		if (!this.open) this.unseen = true;
	}

	/** The "Eraldised" checkbox was ticked or unticked. */
	setStandsVisible(on: boolean): void {
		if (!on) {
			this.standsVisible = false; // the data stays
			return;
		}
		if (this.cadastralId === null || this.standsStatus === 'empty') return;

		this.standsVisible = true;
		if (this.stands) this.fitTarget = 'stands';
		else if (this.standsStatus !== 'loading') void this.#loadStands(this.cadastralId);
	}

	/**
	 * A stand name was clicked in an answer: highlight it (every stand with that name), zoom
	 * to it and open the panel. Does nothing if the loaded stands have no such stand.
	 */
	focusStand(name: string): void {
		if (!this.highlightStand(name)) return;
		this.fitTarget = 'stand';
		this.show();
	}

	/**
	 * Highlight every loaded stand with this name, without moving the map (a stand clicked on
	 * the map). Returns false, and changes nothing, if the loaded stands have no such stand.
	 */
	highlightStand(name: string): boolean {
		const features = (this.stands?.features ?? []).filter((f) => f.properties?.stand === name);
		if (features.length === 0) return false;
		this.highlight = { name, geojson: { type: 'FeatureCollection', features } };
		return true;
	}

	/** The highlight chip's ✕: remove the highlight, leave the view as it is. */
	clearHighlight(): void {
		this.highlight = null;
	}

	show(): void {
		this.open = true;
		this.unseen = false;
	}

	close(): void {
		this.open = false;
	}

	/** The panel has zoomed to `fitTarget`. */
	consumeFit(): void {
		this.fitTarget = null;
	}

	/** A new conversation: empty the map and close the panel. */
	clear(): void {
		this.#startParcel(null);
		this.open = false;
		this.unseen = false;
		this.fitTarget = null;
	}

	/** Switch to another parcel (or none): nothing of the old one stays. */
	#startParcel(cadastralId: string | null): void {
		this.#cancelRequest();
		this.cadastralId = cadastralId;
		this.parcel = null;
		this.stands = null;
		this.highlight = null;
		this.standsVisible = false;
		this.standsStatus = 'idle';
	}

	#cancelRequest(): void {
		this.#request?.abort();
		this.#request = null;
	}

	async #loadStands(cadastralId: string): Promise<void> {
		const controller = new AbortController();
		this.#request = controller;
		this.standsStatus = 'loading';

		let stands: FeatureCollection | null = null;
		try {
			stands = await this.#fetchStands(cadastralId, controller.signal);
		} catch {
			// Handled below: `stands` stays null.
		}
		// The parcel changed, the conversation was reset or the bot's own list arrived in the
		// meantime: this answer is no longer wanted.
		if (this.#request !== controller) return;
		this.#request = null;

		if (stands === null) {
			this.standsStatus = 'error';
			this.standsVisible = false;
		} else if (stands.features.length === 0) {
			this.standsStatus = 'empty';
			this.standsVisible = false;
		} else {
			this.stands = stands;
			this.standsStatus = 'idle';
			// Unticked while loading: keep the data, leave the view alone.
			if (this.standsVisible) this.fitTarget = 'stands';
		}
	}
}
