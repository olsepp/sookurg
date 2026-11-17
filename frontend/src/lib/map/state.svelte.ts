import type { FeatureCollection, MapEvent, MapLayer, MapScope } from '../chat/types';
import {
	fetchPropertyStands as fetchPropertyStandsFromBackend,
	fetchStands as fetchStandsFromBackend,
	type FetchStands
} from './api';
import {
	distanceMeters,
	MAX_MEASUREMENTS,
	type DistanceUnit,
	type LonLat,
	type Measurement
} from './measure';

/** `loading`: the checkbox request is running. `empty`: the scope has no stands. */
export type StandsStatus = 'idle' | 'loading' | 'empty' | 'error';

/** The checkbox request for the current scope. */
type StandsRequest = (signal: AbortSignal) => Promise<FeatureCollection>;

/** What a click on the map does: the usual (`select`: popups, markers) or measuring. */
export type MapTool = 'select' | 'measure';

/** One unit, a whole property, or search matches (spec 07 §8.1). */
export type ScopeKind = 'unit' | 'property' | 'search';

export interface Highlight {
	/** The stand name, e.g. "SJ286-14". */
	name: string;
	/** Its own polygon, so it shows even when the stands are hidden or not loaded. */
	geojson: FeatureCollection;
}

const UNIT_PREFIX = 'ky:';
const PROPERTY_PREFIX = 'kinnistu:';

/** What kind of scope this is; null for none or one this client doesn't know. */
export function scopeKind(scope: MapScope | null): ScopeKind | null {
	if (scope?.startsWith(UNIT_PREFIX)) return 'unit';
	if (scope?.startsWith(PROPERTY_PREFIX)) return 'property';
	if (scope?.startsWith('otsing:')) return 'search';
	return null;
}

/**
 * Whether `event` keeps the map in `scope` (spec 07 §8.1, the same rule as the backend's
 * `stays_in_scope`): its own scope, or a `stand` highlight of one unit while the map shows a
 * property that has that unit among its outlines. `parcel` and `stands` events of such a
 * unit switch to the unit: the user asked about that one unit.
 */
export function staysInScope(
	event: Pick<MapEvent, 'layer' | 'scope'>,
	scope: MapScope | null,
	units: ReadonlySet<string>
): boolean {
	if (event.scope === scope) return true;
	return (
		event.layer === 'stand' &&
		scopeKind(scope) === 'property' &&
		scopeKind(event.scope) === 'unit' &&
		units.has(event.scope.slice(UNIT_PREFIX.length))
	);
}

/**
 * What the map panel shows for one conversation: one scope at a time (one unit, a whole
 * property or search matches), with its unit outlines, the property's outer boundary, the
 * stands, one highlighted stand, or the search matches. Plain state and rules; the
 * components only render it.
 *
 * The chat store feeds it `map` events with `apply()`. Events never open the panel: the user
 * does, with the "Näita kaardil" button.
 */
export class MapState {
	scope = $state<MapScope | null>(null);
	// Raw: the GeoJSON is replaced as a whole and can be large (hundreds of polygons).
	/** The unit outlines, each with its `cadastral_id`. */
	parcel = $state.raw<FeatureCollection | null>(null);
	/** A property's outer boundary (the union of its units). */
	property = $state.raw<FeatureCollection | null>(null);
	stands = $state.raw<FeatureCollection | null>(null);
	highlight = $state.raw<Highlight | null>(null);
	/** Search matches: every unit of every match, with the match's number `n`. */
	matches = $state.raw<FeatureCollection | null>(null);

	/** The "Eraldised" checkbox. */
	standsVisible = $state(false);
	standsStatus = $state<StandsStatus>('idle');
	/** The "Katastriüksus(ed)" and "Kinnistu" checkboxes; back on when the scope switches. */
	unitsVisible = $state(true);
	propertyVisible = $state(true);

	/** The tool buttons. */
	tool = $state<MapTool>('select');
	/** The m / km switch of the measuring tool. */
	distanceUnit = $state<DistanceUnit>('m');
	/**
	 * The finished lines, oldest first, at most `MAX_MEASUREMENTS`. Kept while the panel is
	 * closed and in the select tool; gone when the scope switches or the user removes them.
	 */
	measurements = $state.raw<readonly Measurement[]>([]);
	/** The first point of the line being drawn; null when none is. */
	measureStart = $state.raw<LonLat | null>(null);

	/** The panel is open. */
	open = $state(false);
	/** The map content changed while the panel was closed. */
	unseen = $state(false);
	/** What the map should zoom to next. The panel zooms once and calls `consumeFit()`. */
	fitTarget = $state<MapLayer | null>(null);

	readonly #fetchStands: FetchStands;
	readonly #fetchPropertyStands: FetchStands;
	/** The running checkbox request, if any. */
	#request: AbortController | null = null;
	#nextMeasurementId = 1;

	constructor(
		fetchStands: FetchStands = fetchStandsFromBackend,
		fetchPropertyStands: FetchStands = fetchPropertyStandsFromBackend
	) {
		this.#fetchStands = fetchStands;
		this.#fetchPropertyStands = fetchPropertyStands;
	}

	readonly kind: ScopeKind | null = $derived(scopeKind(this.scope));

	/** The cadastral numbers of the unit outlines on the map. */
	readonly units: ReadonlySet<string> = $derived(
		// Rebuilt when the outlines change and never mutated, so a plain Set is enough.
		// eslint-disable-next-line svelte/prefer-svelte-reactivity
		new Set(
			(this.parcel?.features ?? [])
				.map((feature) => feature.properties?.cadastral_id)
				.filter((id): id is string => typeof id === 'string' && id !== '')
		)
	);

	/** The names of the loaded stands, for the stand links in answers. */
	readonly standNames: ReadonlySet<string> = $derived(
		// eslint-disable-next-line svelte/prefer-svelte-reactivity
		new Set(
			(this.stands?.features ?? [])
				.map((feature) => feature.properties?.stand)
				.filter((name): name is string => typeof name === 'string' && name !== '')
		)
	);

	/** There is something to show, so the "Näita kaardil" button makes sense. */
	get hasContent(): boolean {
		return (
			this.parcel !== null ||
			this.property !== null ||
			this.highlight !== null ||
			this.matches !== null
		);
	}

	/** The "Eraldised" checkbox can load stands: a unit, or a property with its units. */
	get canLoadStands(): boolean {
		return this.#standsRequest() !== null;
	}

	/**
	 * The unit a stand feature belongs to: its own `cadastral_id` (a property's stands), else
	 * the unit the map shows. Null if neither is known.
	 */
	standUnit(cadastralId?: string | null): string | null {
		return cadastralId || this.#unitId();
	}

	/** Take in a `map` event from the chat stream. */
	apply(event: MapEvent): void {
		if (!staysInScope(event, this.scope, this.units)) this.#startScope(event.scope);

		switch (event.layer) {
			case 'parcel':
				this.parcel = event.geojson;
				break;
			case 'property':
				this.property = event.geojson;
				break;
			case 'stands':
				// The bot listed the stands: the conversation is about them, so show them.
				this.#cancelRequest();
				this.stands = event.geojson;
				this.standsStatus = 'idle';
				this.standsVisible = true;
				break;
			case 'stand':
				this.highlight = { name: event.highlight ?? '', geojson: event.geojson };
				// Never a stand without its unit: a highlight that switched the map brings it.
				if (this.parcel === null && event.outline) this.parcel = event.outline;
				break;
			case 'matches':
				this.matches = event.geojson;
				break;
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
		const request = this.#standsRequest();
		if (request === null || this.standsStatus === 'empty') return;

		this.standsVisible = true;
		if (this.stands) this.fitTarget = 'stands';
		else if (this.standsStatus !== 'loading') void this.#loadStands(request);
	}

	/**
	 * A stand name was clicked in an answer: highlight it, zoom to it and open the panel. With
	 * a cadastral number, only that unit's stands with that name; without one, every stand
	 * with that name. Does nothing if the loaded stands have no such stand.
	 */
	focusStand(name: string, cadastralId?: string): void {
		if (!this.highlightStand(name, cadastralId)) return;
		this.fitTarget = 'stand';
		this.show();
	}

	/**
	 * Highlight the loaded stands with this name (of unit `cadastralId` only, if given),
	 * without moving the map (a stand clicked on the map). Returns false, and changes
	 * nothing, if the loaded stands have no such stand.
	 */
	highlightStand(name: string, cadastralId?: string | null): boolean {
		const features = (this.stands?.features ?? []).filter(
			(f) =>
				f.properties?.stand === name &&
				(!cadastralId || this.standUnit(f.properties.cadastral_id) === cadastralId)
		);
		if (features.length === 0) return false;
		this.highlight = { name, geojson: { type: 'FeatureCollection', features } };
		return true;
	}

	/** The highlight chip's ✕: remove the highlight, leave the view as it is. */
	clearHighlight(): void {
		this.highlight = null;
	}

	/** Another line can be started: fewer than `MAX_MEASUREMENTS` are finished. */
	get canStartMeasurement(): boolean {
		return this.measurements.length < MAX_MEASUREMENTS;
	}

	/** A tool button. Leaving the measuring tool drops the line being drawn. */
	setTool(tool: MapTool): void {
		this.tool = tool;
		if (tool !== 'measure') this.measureStart = null;
	}

	/**
	 * A click in the measuring tool: the start of a new line, or the end of the line being
	 * drawn. A start is ignored while `MAX_MEASUREMENTS` lines are finished.
	 */
	addMeasurePoint(point: LonLat): void {
		const from = this.measureStart;
		if (from === null) {
			if (this.canStartMeasurement) this.measureStart = point;
			return;
		}
		const id = this.#nextMeasurementId++;
		const line = { id, from, to: point, meters: distanceMeters(from, point) };
		this.measurements = [...this.measurements, line];
		this.measureStart = null;
	}

	/** Escape while a line is being drawn: drop its first point. */
	cancelMeasureStart(): void {
		this.measureStart = null;
	}

	/** A line's ✕. */
	removeMeasurement(id: number): void {
		this.measurements = this.measurements.filter((line) => line.id !== id);
	}

	/** "Eemalda kõik": every line, and the one being drawn. */
	clearMeasurements(): void {
		this.measurements = [];
		this.measureStart = null;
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

	/** A new conversation: empty the map, back to the select tool, close the panel. */
	clear(): void {
		this.#startScope(null);
		this.tool = 'select';
		this.open = false;
		this.unseen = false;
		this.fitTarget = null;
	}

	/** Switch to another scope (or none): nothing of the old one stays. */
	#startScope(scope: MapScope | null): void {
		this.#cancelRequest();
		this.scope = scope;
		this.parcel = null;
		this.property = null;
		this.stands = null;
		this.highlight = null;
		this.matches = null;
		this.standsVisible = false;
		this.standsStatus = 'idle';
		this.unitsVisible = true;
		this.propertyVisible = true;
		this.clearMeasurements();
	}

	/** The unit the map shows, in a unit scope. */
	#unitId(): string | null {
		return this.kind === 'unit' ? this.scope!.slice(UNIT_PREFIX.length) : null;
	}

	/**
	 * What the "Eraldised" checkbox loads: a unit's stands, or a property's (asked for by its
	 * smallest cadastral number); null in search scope or without units.
	 */
	#standsRequest(): StandsRequest | null {
		const unit = this.#unitId();
		if (unit !== null) return (signal) => this.#fetchStands(unit, signal);
		if (this.kind !== 'property' || this.units.size === 0) return null;
		// Cadastral numbers have a fixed format, so the string order is the numeric one.
		const first = [...this.units].sort()[0];
		return (signal) => this.#fetchPropertyStands(first, signal);
	}

	#cancelRequest(): void {
		this.#request?.abort();
		this.#request = null;
	}

	async #loadStands(request: StandsRequest): Promise<void> {
		const controller = new AbortController();
		this.#request = controller;
		this.standsStatus = 'loading';

		let stands: FeatureCollection | null = null;
		try {
			stands = await request(controller.signal);
		} catch {
			// Handled below: `stands` stays null.
		}
		// The scope changed, the conversation was reset or the bot's own list arrived in the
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
