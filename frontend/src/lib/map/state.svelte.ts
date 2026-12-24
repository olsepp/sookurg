import { SvelteSet } from 'svelte/reactivity';
import type { FeatureCollection, MapEvent, MapLayer, MapScope } from '../chat/types';
import {
	fetchNotifications as fetchNotificationsFromBackend,
	fetchPropertyNotifications as fetchPropertyNotificationsFromBackend,
	fetchPropertyProtection as fetchPropertyProtectionFromBackend,
	fetchPropertyStands as fetchPropertyStandsFromBackend,
	fetchProtection as fetchProtectionFromBackend,
	fetchStands as fetchStandsFromBackend,
	type FetchNotifications,
	type FetchProtection,
	type FetchStands
} from './api';
import { LandLayer, type LandLayerStatus, type LandRequest } from './land-layer.svelte';
import {
	closeAlong,
	crossesOutline,
	makeLine,
	makeArea,
	makeBorderArea,
	MAX_AREAS,
	MAX_LINE_POINTS,
	MAX_MEASUREMENTS,
	movePoint,
	type AreaMeasurement,
	type BorderPosition,
	type BorderSide,
	type LonLat,
	type Measurement,
	type MeasureUnit,
	type Outline,
	type PointHandle,
	type Sketch,
	type ViewCoordinate
} from './measure';
import { MAX_NOTES, noteText, type MapNote } from './notes';
import type { NotificationCollection } from './notifications';
import { anyOverlaps, type ProtectionCollection } from './protection';
import { fromSaved, toSaved, type SavedMeasurements } from './saved';
import {
	addFix,
	BORDER_ASK_METERS,
	MAX_BORDER_CANDIDATES,
	MAX_TRACK_POINTS,
	simplifyTrack,
	UNDO_TRACK_MS,
	type BorderCandidate,
	type TrackPoint
} from './track';

/** The title of every control disabled while a track records (spec 15 §7.4). */
export const MSG_TRACK_LOCKED = 'Rada salvestub. Lõpeta rada enne.';
/** The same for the map's own controls, next to the track's state (spec 16 §5.9). */
export const MSG_FINISH_TRACK = 'Lõpeta rada enne.';

/** A measuring point being dragged; `to` is null until the pointer has moved. */
export interface PointDrag {
	handle: PointHandle;
	to: LonLat | null;
	/** The outlines `to` snapped onto (spec 10 §5.1); empty when it didn't snap. */
	on: readonly BorderPosition[];
}

/**
 * Why a click in the area tool was refused: no area can be started (`full`, `MAX_AREAS`
 * are finished), a side is being chosen (`choosing`), the new side would cross another
 * (`sides`), or the line ending on an outline would cross it or itself (`border`, spec 10
 * §6.2).
 */
export type AreaRefusal = 'full' | 'choosing' | 'sides' | 'border';

/** An outline the drawn line ends on and can be closed along (spec 10 §6.2). */
export interface BorderOption {
	key: string;
	/** For the "Piir:" switch and the area's tooltip, e.g. "eraldis 14". */
	name: string;
	/** A copy of the outline's ring (view, closed). */
	ring: readonly ViewCoordinate[];
	/** The area the ring encloses on the view, for choosing the smallest. */
	area: number;
	/** Where the first drawn point lies on the ring. */
	start: BorderPosition;
	/** Where the line's end lies on the ring. */
	end: BorderPosition;
	/** The two sides the line makes with it, the larger first; at least one is valid. */
	sides: readonly [BorderSide, BorderSide];
}

/** The drawn line ended on an outline: one of its two sides becomes the area (spec 10 §6.3). */
export interface AreaChoice {
	/** The drawn line: the corners of the area being drawn, then its end on the outline. */
	points: readonly LonLat[];
	/** The outlines it can be closed along, the smallest first (the "Piir:" switch). */
	options: readonly BorderOption[];
	/** The one whose sides are shown; by default the smallest (spec 10 §9.1). */
	chosen: BorderOption;
}

/**
 * A GPS start or end point lies near a visible outline: should it go onto it (spec 15 §7.6)?
 */
export interface BorderQuestion {
	at: 'start' | 'end';
	/** The GPS point it is about, where "Jäta siia" keeps it. */
	point: LonLat;
	/** Nearest first, at most `MAX_BORDER_CANDIDATES`, all within `BORDER_ASK_METERS`. */
	candidates: readonly BorderCandidate[];
	/** The one "Pane piirile" puts the point on; by default the nearest. */
	chosen: BorderCandidate;
}

/** The outlines near a GPS point, as `borderCandidates` gives them (the map panel's). */
export type BorderFinder = (point: LonLat) => readonly BorderCandidate[];

/** `loading`: the checkbox request is running. `empty`: the scope has no stands. */
export type StandsStatus = 'idle' | 'loading' | 'empty' | 'error';

/** The checkbox request for the current scope. */
type StandsRequest = (signal: AbortSignal) => Promise<FeatureCollection>;

/**
 * Where the layers the map loads itself come from: "Looduskaitse" (spec 08 §7) and
 * "Metsateatised" (spec 13 §7). The backend's endpoints by default.
 */
export interface LandFetchers {
	/** A unit's protection. */
	unit?: FetchProtection;
	/** A property's protection, asked for by one of its units. */
	property?: FetchProtection;
	/** A unit's forest notifications. */
	notifications?: FetchNotifications;
	/** A property's forest notifications, asked for by one of its units. */
	propertyNotifications?: FetchNotifications;
}

/** One land layer's two fetchers: a unit's, and a property's by one of its units. */
interface LandFetch<T> {
	unit: (cadastralId: string, signal?: AbortSignal) => Promise<T>;
	property: (cadastralId: string, signal?: AbortSignal) => Promise<T>;
}

/**
 * What a click on the map does: the usual (`select`: popups, markers), measuring a straight
 * line (`measure`), a line through several points (`path`, spec 12), an area (`area`), or
 * placing one note (`note`, spec 14).
 */
export type MapTool = 'select' | 'measure' | 'path' | 'area' | 'note';

/** The two line tools behind the distance button (spec 12 §5.1). */
export type LineTool = 'measure' | 'path';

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
	/**
	 * The protected areas, zones and objects within 500 m of the scope's land (spec 08 §8.1).
	 * Loaded once per unit or property scope, as soon as its unit outlines are on the map.
	 */
	get protection(): ProtectionCollection | null {
		return this.#protection.data;
	}
	/** The "Looduskaitse" checkbox; ticked by itself when something overlaps the land. */
	get protectionVisible(): boolean {
		return this.#protection.visible;
	}
	get protectionStatus(): LandLayerStatus {
		return this.#protection.status;
	}
	/**
	 * The valid forest notifications on the scope's land (spec 13 §8.1). Loaded like
	 * protection, once per unit or property scope.
	 */
	get notifications(): NotificationCollection | null {
		return this.#notifications.data;
	}
	/** The "Metsateatised" checkbox: off until the user ticks it, never on by itself. */
	get notificationsVisible(): boolean {
		return this.#notifications.visible;
	}
	get notificationsStatus(): LandLayerStatus {
		return this.#notifications.status;
	}
	/** The "Katastriüksus(ed)" and "Kinnistu" checkboxes; back on when the scope switches. */
	unitsVisible = $state(true);
	propertyVisible = $state(true);

	/** The tool buttons. */
	tool = $state<MapTool>('select');
	/** The m / ha / km switch of the measuring tools. */
	measureUnit = $state<MeasureUnit>('m');
	/**
	 * The "Haaku piiridele" checkbox: measuring points snap to the visible outlines (spec 10
	 * §5.4). Kept while the page is open, through scope switches and new conversations.
	 */
	snapping = $state(true);
	/**
	 * The line tool last chosen in the distance button's menu (spec 12 §5.1). Kept while the
	 * page is open, through scope switches and new conversations, like `snapping`.
	 */
	lineTool = $state<LineTool>('measure');
	/**
	 * The finished lines, oldest first, at most `MAX_MEASUREMENTS`. Kept while the panel is
	 * closed and in the select tool; gone when the scope switches or the user removes them.
	 */
	measurements = $state.raw<readonly Measurement[]>([]);
	/**
	 * The points of the line being drawn, by either line tool; empty when none is. While a
	 * track records, the track's points (so the panel draws it as the line being drawn).
	 */
	linePoints = $state.raw<readonly LonLat[]>([]);
	/**
	 * The "GPS" toggle of the measuring tools (spec 15 §6.1). Kept while the page is open,
	 * through scope switches and new conversations, like `snapping`; never stored. The toggle
	 * sets it with `setGpsMode`.
	 */
	gpsMode = $state(false);
	/**
	 * "Rada" (true) or "Punktid" in the multi-point line tool's GPS mode (spec 15 §7.2). Kept
	 * like `gpsMode`.
	 */
	gpsTrack = $state(false);
	/** The raw track being recorded (spec 15 §7.2), oldest first; empty when none is. */
	get track(): readonly TrackPoint[] {
		return this.#track;
	}
	/**
	 * A track is being recorded: from `startTrack()` until it is finished or dropped, paused
	 * included. The app is locked to the map meanwhile (spec 15 §7.4).
	 */
	get recording(): boolean {
		return this.#recording;
	}
	/** "Peata": the recording track ignores the automatic fixes until `resumeTrack()`. */
	get paused(): boolean {
		return this.#paused;
	}
	/**
	 * A GPS start or end point near an outline asks whether it goes onto it (spec 15 §7.6);
	 * null when nothing is asked.
	 */
	borderQuestion = $state.raw<BorderQuestion | null>(null);
	/**
	 * A tool picked while a track records: the box asks "Rada on pooleli. Lõpeta see enne?"
	 * instead of switching (spec 15 §7.4). Null when nothing is asked.
	 */
	toolSwitch = $state<MapTool | null>(null);
	/** "Lõpeta rada" of the tool switch waits for the end question: the tool to switch to. */
	#switchAfterEnd: MapTool | null = null;
	#track = $state.raw<readonly TrackPoint[]>([]);
	/** For each point of `linePoints`: it is a GPS point (asked about at the end), not a click. */
	#lineGps: readonly boolean[] = [];
	#findBorder: BorderFinder | null = null;
	#recording = $state(false);
	#paused = $state(false);
	/**
	 * The finished areas, oldest first, at most `MAX_AREAS`. Kept and dropped like
	 * `measurements`.
	 */
	areas = $state.raw<readonly AreaMeasurement[]>([]);
	/** The corners of the area being drawn, in order; empty when none is. */
	areaPoints = $state.raw<readonly LonLat[]>([]);
	/**
	 * Every outline the first corner of the area being drawn lies on, with its position
	 * (spec 10 §6.2); empty when it didn't snap onto one, or no area is being drawn.
	 */
	areaStartOn = $state.raw<readonly BorderPosition[]>([]);
	/**
	 * The drawn line ended on an outline its first corner also lies on: the user picks a side
	 * (spec 10 §6.3). Null otherwise. `areaPoints` stays as it was, without the line's end.
	 */
	areaChoice = $state.raw<AreaChoice | null>(null);
	/**
	 * "Jätka" was clicked when the area being drawn had this many corners: from
	 * then on the line is drawn freely and doesn't end along an outline (a click on one is a
	 * corner), until it is undone below that. Null otherwise.
	 */
	#drawnFreelyFrom = $state<number | null>(null);
	/**
	 * The ids of the finished lines and areas hidden on the map (the eye buttons). Hidden,
	 * they stay listed and saved, but can't be grabbed. Not saved; a new line or area shows.
	 */
	readonly hidden = new SvelteSet<number>();
	/**
	 * The notes on the map (spec 14), oldest first, at most `MAX_NOTES`. Saved with the
	 * measurements and dropped with them by a scope switch, but not by "Eemalda kõik".
	 */
	notes = $state.raw<readonly MapNote[]>([]);
	/**
	 * Where the note being written was placed, before its text is saved (spec 14 §5.2); null
	 * when none is. Never saved.
	 */
	draftNote = $state.raw<LonLat | null>(null);
	/** The measuring point or note being dragged, if any. Changes nothing until it is dropped. */
	drag = $state.raw<PointDrag | null>(null);
	/**
	 * Why the finished lines, areas and notes couldn't be saved with the chat (spec 11 §6.4),
	 * e.g. "Mõõtmisi ja märkmeid ei õnnestunud salvestada."; null when they could, or nothing
	 * was saved. Set by the chat store.
	 */
	measurementsSaveError = $state<string | null>(null);

	/** The panel is open. */
	open = $state(false);
	/** The map content changed while the panel was closed. */
	unseen = $state(false);
	/** What the map should zoom to next. The panel zooms once and calls `consumeFit()`. */
	fitTarget = $state<MapLayer | null>(null);

	readonly #fetchStands: FetchStands;
	readonly #fetchPropertyStands: FetchStands;
	readonly #fetchProtection: LandFetch<ProtectionCollection>;
	readonly #fetchNotifications: LandFetch<NotificationCollection>;
	readonly #protection = new LandLayer<ProtectionCollection>(anyOverlaps);
	readonly #notifications = new LandLayer<NotificationCollection>();
	/** The running checkbox request, if any. */
	#request: AbortController | null = null;
	/** The next id of a line, an area or a note (one counter, so restoring can share it). */
	#nextId = 1;
	readonly #onMeasurementsChange: () => void;
	readonly #now: () => Date;

	constructor(
		fetchStands: FetchStands = fetchStandsFromBackend,
		fetchPropertyStands: FetchStands = fetchPropertyStandsFromBackend,
		{
			unit = fetchProtectionFromBackend,
			property = fetchPropertyProtectionFromBackend,
			notifications = fetchNotificationsFromBackend,
			propertyNotifications = fetchPropertyNotificationsFromBackend
		}: LandFetchers = {},
		/**
		 * Called after the user changed the finished lines, areas or notes (spec 11 §6.1, spec
		 * 14 §7.3), so they can be saved; never by `apply()`, `clear()`, a scope switch,
		 * `restoreMeasurements()`, placing a note or dropping its draft.
		 */
		onMeasurementsChange: () => void = () => {},
		/** The clock for a note's dates and a track's point times. */
		// Only read once for its ISO string, never kept or changed: no SvelteDate needed.
		// eslint-disable-next-line svelte/prefer-svelte-reactivity
		now: () => Date = () => new Date()
	) {
		this.#onMeasurementsChange = onMeasurementsChange;
		this.#now = now;
		this.#fetchStands = fetchStands;
		this.#fetchPropertyStands = fetchPropertyStands;
		this.#fetchProtection = { unit, property };
		this.#fetchNotifications = { unit: notifications, property: propertyNotifications };
	}

	readonly kind: ScopeKind | null = $derived(scopeKind(this.scope));

	/** The measurements with the dragged point where the pointer is; null without a move. */
	readonly #dragged = $derived.by(() => {
		const drag = this.drag;
		if (drag?.to == null) return null;
		return movePoint(this.#measured(), drag.handle, drag.to);
	});

	/**
	 * The measurements as shown: with the point being dragged where the pointer is, its
	 * lengths and areas measured again. Without a drag, the measurements themselves.
	 */
	readonly sketch: Sketch = $derived(this.#dragged?.sketch ?? this.#measured());

	/** The dragged point makes an area's sides cross: dropping it there puts it back. */
	readonly dragBlocked: boolean = $derived(this.#dragged !== null && !this.#dragged.valid);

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

		// Once the scope's unit outlines are here (a `parcel` event, or a stand link's
		// `outline`): its protection and notifications. Replaying a saved chat comes through
		// here too. Neither moves the map, opens the panel or counts as unseen.
		this.#protection.loadOnce(this.#landRequest(this.#fetchProtection));
		this.#notifications.loadOnce(this.#landRequest(this.#fetchNotifications));
	}

	/**
	 * The "Looduskaitse" checkbox was ticked or unticked. Ticking it after a failed load loads
	 * again; it does nothing while loading or when nothing is near.
	 */
	setProtectionVisible(on: boolean): void {
		this.#protection.setVisible(on, this.#landRequest(this.#fetchProtection));
	}

	/**
	 * The "Metsateatised" checkbox was ticked or unticked. As "Looduskaitse": ticking it after
	 * a failed load loads again; nothing while loading or when the land has none.
	 */
	setNotificationsVisible(on: boolean): void {
		this.#notifications.setVisible(on, this.#landRequest(this.#fetchNotifications));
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

	/**
	 * A tool button. Leaving a measuring tool drops the line or area being drawn, a switch
	 * between the two line tools too. The draft note stays: it is placed in `select`.
	 */
	setTool(tool: MapTool): void {
		if (tool !== this.tool) {
			this.#setLine([], []);
			this.#stopTrack();
			this.borderQuestion = null;
		}
		this.tool = tool;
		this.#switchAfterEnd = null;
		if (tool !== 'area') this.#resetArea();
	}

	/**
	 * A tool button: `setTool`, but while a track records another tool only asks first
	 * (`toolSwitch`, spec 15 §7.4), as switching would drop the track. Returns whether it
	 * switched (or the tool was already on).
	 */
	chooseTool(tool: MapTool): boolean {
		if (this.#recording && tool !== this.tool) {
			this.toolSwitch = tool;
			return false;
		}
		this.#switchTool(tool);
		return true;
	}

	/**
	 * A row of the distance button's menu: remember the line tool and turn it on (as
	 * `chooseTool`). "Murdjoon" goes back from "GPS-rada" to points (both are the `path` tool),
	 * unless a track records.
	 */
	chooseLineTool(tool: LineTool): boolean {
		if (tool === 'path' && !this.#recording) this.gpsTrack = false;
		return this.chooseTool(tool);
	}

	/**
	 * "GPS-rada" in the distance button's menu (spec 16 §5.7): the multi-point line, GPS mode
	 * and track mode at once. A line being drawn with that tool is kept. Nothing while a track
	 * records. Returns whether it was set.
	 */
	startTrackMode(): boolean {
		if (this.#recording) return false;
		this.#switchTool('path');
		this.gpsMode = true;
		this.gpsTrack = true;
		return true;
	}

	/**
	 * The "GPS" toggle. Not off while a track records (spec 16 §5.9): the track would stay open
	 * but get no more points. Returns whether it was set.
	 */
	setGpsMode(on: boolean): boolean {
		if (!on && this.#recording) return false;
		this.gpsMode = on;
		return true;
	}

	/**
	 * "Lõpeta rada" of the tool switch: finish the track, then switch. When the end question
	 * opens, the switch waits for its answer ("Tagasi" keeps the track and the tool).
	 */
	finishTrackAndSwitch(): void {
		const tool = this.toolSwitch;
		if (tool === null) return;
		this.toolSwitch = null;
		if (this.finishLine()) this.#switchTool(tool);
		else if (this.borderQuestion?.at === 'end') this.#switchAfterEnd = tool;
	}

	/** "Katkesta rada" of the tool switch: drop the track and switch. */
	cancelTrackAndSwitch(): void {
		const tool = this.toolSwitch;
		if (tool === null) return;
		this.toolSwitch = null;
		this.cancelLine();
		this.#switchTool(tool);
	}

	/** "Tagasi" (or Escape) of the tool switch: keep recording in the tool there is. */
	keepTrack(): void {
		this.toolSwitch = null;
	}

	#switchTool(tool: MapTool): void {
		if (tool === 'measure' || tool === 'path') this.lineTool = tool;
		this.setTool(tool);
	}

	/**
	 * Where the outlines near a GPS point come from, for the border question (spec 15 §7.6):
	 * the map panel sets it while it is shown (only it has the features); null otherwise,
	 * and then nothing is asked.
	 */
	setBorderFinder(find: BorderFinder | null): void {
		this.#findBorder = find;
	}

	/**
	 * A click in a line tool. Straight line (`measure`): the start of a new line, or the end
	 * of the line being drawn. Multi-point line (`path`): the start, or the next point;
	 * nothing once the line has `MAX_LINE_POINTS`. A start is ignored while
	 * `MAX_MEASUREMENTS` lines are finished. While a track records, a pinned track point
	 * (as "Lisa punkt"). Nothing while an end question is open.
	 *
	 * `gps`: the point is the phone's position ("Lisa punkt"), not a click. Near an
	 * outline, a start asks the start question and a straight line's end the end question,
	 * which the line then waits for (spec 15 §7.6).
	 */
	addLinePoint(point: LonLat, { gps = false }: { gps?: boolean } = {}): void {
		if (this.borderQuestion?.at === 'end') return;
		if (this.#recording) {
			this.addTrackFix(point, { manual: true, gps });
			return;
		}
		const points = this.linePoints;
		if (points.length === 0) {
			if (!this.canStartMeasurement) return;
			this.#setLine([point], [gps]);
			if (gps) this.#ask('start', point);
			return;
		}
		if (this.tool === 'path') {
			if (points.length < MAX_LINE_POINTS) {
				this.#setLine([...points, point], [...this.#lineGps, gps]);
			}
			return;
		}
		if (gps && this.#ask('end', point)) return;
		this.#addLine([points[0], point]);
	}

	/** The multi-point line being drawn can be finished: it has 2 points or more. */
	get canFinishLine(): boolean {
		return this.tool === 'path' && this.linePoints.length >= 2;
	}

	/**
	 * A click on the last point, Enter or "Lõpeta": the multi-point line being drawn is
	 * finished. Ignored (returns false) unless `canFinishLine`. A track is simplified to at
	 * most `MAX_LINE_POINTS` points, keeping its ends and pinned points (spec 15 §7.3), and
	 * stops recording.
	 *
	 * When the last point is a GPS point near an outline, the end question opens instead and
	 * the line waits for its answer (returns false; spec 15 §7.6).
	 */
	finishLine(): boolean {
		if (!this.canFinishLine || this.borderQuestion?.at === 'end') return false;
		if (this.#lineGps.at(-1) && this.#ask('end', this.linePoints.at(-1)!)) return false;
		this.#finishLineNow();
		return true;
	}

	#finishLineNow(): void {
		const points = this.#recording ? simplifyTrack(this.#track, MAX_LINE_POINTS) : this.linePoints;
		this.#stopTrack();
		this.#addLine(points);
	}

	#addLine(points: readonly LonLat[]): void {
		this.measurements = [...this.measurements, makeLine(this.#nextId++, points)];
		this.#setLine([], []);
		// A start question still open counts as "Jäta siia".
		this.borderQuestion = null;
		this.#onMeasurementsChange();
	}

	/**
	 * Backspace or "Võta tagasi" while a line is being drawn: drop its last point. While a
	 * track records: drop its points of the last `UNDO_TRACK_MS`, or the last one if none is
	 * that new (spec 15 §7.2); recording goes on. While an end question is open: only close
	 * it, as "Tagasi".
	 */
	undoLinePoint(): void {
		if (this.borderQuestion?.at === 'end') {
			this.closeBorderQuestion();
			return;
		}
		if (!this.#recording) {
			this.#setLine(this.linePoints.slice(0, -1), this.#lineGps.slice(0, -1));
		} else {
			const since = this.#now().getTime() - UNDO_TRACK_MS;
			let keep = this.#track.length;
			while (keep > 0 && this.#track[keep - 1].time >= since) keep--;
			if (keep === this.#track.length) keep--;
			keep = Math.max(keep, 0);
			this.#setTrack(this.#track.slice(0, keep), this.#lineGps.slice(0, keep));
		}
		// The first point is gone: the start question with it.
		if (this.linePoints.length === 0) this.borderQuestion = null;
	}

	/** Escape or "Katkesta" while a line is being drawn: drop it (a track too). */
	cancelLine(): void {
		this.#setLine([], []);
		this.#stopTrack();
		this.borderQuestion = null;
	}

	/**
	 * The track has `MAX_TRACK_POINTS` points: recording ignores the automatic fixes ("Rada on
	 * liiga pikk. Lõpeta joon."), though the track stays open until finished or dropped.
	 */
	get trackFull(): boolean {
		return this.#track.length >= MAX_TRACK_POINTS;
	}

	/**
	 * Another pinned point fits: the first point, the pinned ones and the end (which may be
	 * an automatic point) are always kept by `simplifyTrack`, so together they must fit in
	 * `MAX_LINE_POINTS` ("Kõige rohkem 100 käsitsi punkti.").
	 */
	get canPinTrackPoint(): boolean {
		const kept = this.#track.filter(({ pinned }, i) => pinned || i === 0).length;
		// The new pinned point, and an automatic end after it.
		return kept + 2 <= MAX_LINE_POINTS;
	}

	/**
	 * "Alusta" can start a track: the multi-point line tool, none recording, room for a line,
	 * and the line being drawn (if any) leaves room for the track's end.
	 */
	get canStartTrack(): boolean {
		const drawn = this.linePoints.length;
		return (
			this.tool === 'path' &&
			!this.#recording &&
			(drawn > 0 ? drawn < MAX_LINE_POINTS : this.canStartMeasurement)
		);
	}

	/**
	 * "Alusta" (spec 15 §7.2): start recording at `point`, the current fix. A line being drawn
	 * is continued: its points become pinned track points (they were placed by hand), and
	 * `point` follows them as an automatic one. Ignored unless `canStartTrack`. A new track's
	 * first point near an outline asks the start question (spec 15 §7.6).
	 */
	startTrack(point: LonLat): boolean {
		if (!this.canStartTrack) return false;
		// Time 0, older than any fix: the 10 s undo takes them back one at a time.
		const drawn = this.linePoints.map((p): TrackPoint => ({ point: p, pinned: true, time: 0 }));
		const track = addFix(drawn, { point, time: this.#now().getTime() });
		this.#recording = true;
		this.#paused = false;
		this.#setTrack(track, track === drawn ? this.#lineGps : [...this.#lineGps, true]);
		if (drawn.length === 0) this.#ask('start', point);
		return true;
	}

	/**
	 * A fix while a track records (spec 15 §7.2): added once it is `TRACK_SPACING` from the
	 * last point, not while paused or `trackFull`. `manual` ("Lisa punkt", a map click):
	 * always added, pinned, also while paused, unless `canPinTrackPoint` is false. `gps`:
	 * the point is the phone's position (true but for a map click). Nothing while an end
	 * question is open: the user stands at the end. Returns whether it was added. The caller
	 * passes only usable fixes.
	 */
	addTrackFix(
		point: LonLat,
		{ manual = false, gps = true }: { manual?: boolean; gps?: boolean } = {}
	): boolean {
		if (!this.#recording || this.borderQuestion?.at === 'end') return false;
		if (manual ? !this.canPinTrackPoint : this.#paused || this.trackFull) return false;
		const track = addFix(this.#track, { point, time: this.#now().getTime() }, { manual });
		if (track === this.#track) return false;
		this.#setTrack(track, [...this.#lineGps, gps]);
		return true;
	}

	/** "Peata": automatic fixes are ignored until "Jätka". */
	pauseTrack(): void {
		if (this.#recording) this.#paused = true;
	}

	/** "Jätka": the next usable fix is added again, joined by a straight segment. */
	resumeTrack(): void {
		this.#paused = false;
	}

	#setLine(points: readonly LonLat[], gps: readonly boolean[]): void {
		this.linePoints = points;
		this.#lineGps = gps;
	}

	#setTrack(track: readonly TrackPoint[], gps: readonly boolean[]): void {
		this.#track = track;
		this.#setLine(
			track.map(({ point }) => point),
			gps
		);
	}

	/** No track records; `linePoints` is left to the caller. */
	#stopTrack(): void {
		this.#track = [];
		this.#recording = false;
		this.#paused = false;
		this.toolSwitch = null;
		this.#switchAfterEnd = null;
	}

	/**
	 * The border question for the GPS `point` (spec 15 §7.6): opened when snapping is on and
	 * an outline (of those `only` keeps) is within `BORDER_ASK_METERS`. An end question
	 * replaces a start question still open, which then counts as "Jäta siia". Returns
	 * whether it opened.
	 */
	#ask(
		at: BorderQuestion['at'],
		point: LonLat,
		only: (candidate: BorderCandidate) => boolean = () => true
	): boolean {
		if (!this.snapping || this.#findBorder === null) return false;
		const candidates = this.#findBorder(point)
			.filter((c) => c.distance <= BORDER_ASK_METERS && only(c))
			.sort((a, b) => a.distance - b.distance)
			.slice(0, MAX_BORDER_CANDIDATES);
		if (candidates.length === 0) return false;
		this.borderQuestion = { at, point, candidates, chosen: candidates[0] };
		return true;
	}

	/** A row of the border question: the outline "Pane piirile" would put the point on. */
	chooseBorder(key: string): void {
		const question = this.borderQuestion;
		const chosen = question?.candidates.find((candidate) => candidate.key === key);
		if (question && chosen) this.borderQuestion = { ...question, chosen };
	}

	/**
	 * "Pane piirile" (`onBorder`) or "Jäta siia" (spec 15 §7.6). A start: the first point
	 * moves onto the chosen outline, or stays. An end: the point goes where chosen and the
	 * line is finished, or the area takes it as a click there (an end on an outline its first
	 * corner shares leads to the side choice). Returns true, or why the area refused the
	 * point (then the question is closed and nothing else changes).
	 */
	answerBorder(onBorder: boolean): true | AreaRefusal {
		const question = this.borderQuestion;
		if (question === null) return true;
		this.borderQuestion = null;
		const { chosen } = question;
		const point = onBorder ? chosen.point : question.point;
		if (question.at === 'start') {
			return onBorder ? this.#moveStart(chosen) : true;
		}
		if (this.tool === 'area') {
			return onBorder
				? this.addAreaPoint(point, chosen.on, chosen.outlines)
				: this.addAreaPoint(point);
		}
		if (this.tool === 'measure') {
			if (this.linePoints.length > 0) this.#addLine([this.linePoints[0], point]);
			return true;
		}
		const switchTo = this.#switchAfterEnd;
		this.#switchAfterEnd = null;
		if (!this.canFinishLine) return true;
		if (onBorder) this.#moveLinePoint(this.linePoints.length - 1, point);
		this.#finishLineNow();
		if (switchTo !== null) this.#switchTool(switchTo);
		return true;
	}

	/** "Tagasi": close the question; nothing is finished, the point stays as taken. */
	closeBorderQuestion(): void {
		this.borderQuestion = null;
		this.#switchAfterEnd = null;
	}

	/** The start question's "Pane piirile": the first point (or corner) onto `chosen`. */
	#moveStart(chosen: BorderCandidate): true | AreaRefusal {
		if (this.tool === 'area') {
			if (this.areaPoints.length === 0) return true;
			const moved = movePoint(this.#measured(), { kind: 'drawing', index: 0 }, chosen.point);
			if (moved === null) return true;
			if (!moved.valid) return 'sides';
			this.areaPoints = moved.sketch.areaPoints;
			this.areaStartOn = chosen.on;
			return true;
		}
		if (this.linePoints.length > 0) this.#moveLinePoint(0, chosen.point);
		return true;
	}

	/** Point `index` of the line being drawn (or the track) to `to`. */
	#moveLinePoint(index: number, to: LonLat): void {
		if (this.#recording) {
			const track = this.#track.map((p, i) => (i === index ? { ...p, point: to } : p));
			this.#setTrack(track, this.#lineGps);
		} else {
			this.#setLine(
				this.linePoints.map((p, i) => (i === index ? to : p)),
				this.#lineGps
			);
		}
	}

	/** A line's ✕. */
	removeMeasurement(id: number): void {
		const measurements = this.measurements.filter((line) => line.id !== id);
		if (measurements.length === this.measurements.length) return;
		this.measurements = measurements;
		this.hidden.delete(id); // a removed one is no longer hidden
		this.#onMeasurementsChange();
	}

	/** Another area can be started: fewer than `MAX_AREAS` are finished. */
	get canStartArea(): boolean {
		return this.areas.length < MAX_AREAS;
	}

	/** The area being drawn has enough corners to be closed on its first one. */
	get canCloseArea(): boolean {
		return this.areaPoints.length >= 3 && this.areaChoice === null;
	}

	/**
	 * The area being drawn can end along an outline (spec 10 §6.2): its first corner lies on
	 * one, and the user hasn't chosen to draw on freely ("Jätka").
	 */
	get canEndAlongOutline(): boolean {
		const points = this.areaPoints.length;
		const freely = this.#drawnFreelyFrom;
		return points > 0 && this.areaStartOn.length > 0 && (freely === null || points < freely);
	}

	/**
	 * A click in the area tool, in the order of spec 10 §6.2: on the first corner, the area
	 * closes as with `closeArea()`; on an outline the first corner also lies on, the line ends
	 * there and a side is to be chosen (`areaChoice`), unless it is drawn freely after
	 * "Jätka"; else the next corner. `on`: the
	 * outlines the point snapped onto (spec 10 §5.1), kept for the first corner. `outlines`:
	 * their rings (only the panel has the features), copied when the line ends.
	 *
	 * Returns true when the point was taken, else why it was refused; nothing changes then.
	 * Of several shared outlines, those the line would cross are left out; the point is
	 * refused (`border`) only when it would cross them all.
	 *
	 * `gps`: the point is the phone's position, not snapped (spec 15 §7.6). Near an outline,
	 * the first corner asks the start question; a corner near an outline the first corner
	 * lies on asks the end question, and the area waits for its answer (true). While an end
	 * question is open, every point is refused (`choosing`).
	 */
	addAreaPoint(
		point: LonLat,
		on: readonly BorderPosition[] = [],
		outlines: readonly Outline[] = [],
		{ gps = false }: { gps?: boolean } = {}
	): true | AreaRefusal {
		const points = this.areaPoints;
		if (this.areaChoice !== null || this.borderQuestion?.at === 'end') return 'choosing';
		if (points.length === 0) {
			if (!this.canStartArea) return 'full';
			this.areaPoints = [point];
			this.areaStartOn = on;
			if (gps) this.#ask('start', point);
			return true;
		}
		if (point[0] === points[0][0] && point[1] === points[0][1]) {
			// With fewer than 3 corners: a side back along the first one.
			return this.closeArea() ? true : 'sides';
		}
		if (gps && this.canEndAlongOutline) {
			const start = this.areaStartOn;
			const shared = (c: BorderCandidate) =>
				c.on.some((position) => start.some((s) => s.key === position.key));
			if (this.#ask('end', point, shared)) return true;
		}
		const line = [...points, point];
		const options = this.canEndAlongOutline ? this.#borderOptions(line, on, outlines) : null;
		if (options !== null) {
			if (options.length === 0) return 'border';
			this.areaChoice = { points: line, options, chosen: options[0] };
			return true;
		}
		if (crossesOutline(points, point)) return 'sides';
		this.areaPoints = line;
		return true;
	}

	/**
	 * The outlines of `outlines` that the drawn `line` ends on and its first corner lies on
	 * too, each with the sides the line makes with it: only those it doesn't cross, the
	 * smallest first. Null when the line's end shares no outline with its first corner.
	 */
	#borderOptions(
		line: readonly LonLat[],
		on: readonly BorderPosition[],
		outlines: readonly Outline[]
	): BorderOption[] | null {
		const options: BorderOption[] = [];
		let shared = false;
		for (const outline of outlines) {
			const start = this.areaStartOn.find((position) => position.key === outline.key);
			const end = on.find((position) => position.key === outline.key);
			if (!start || !end || options.some((option) => option.key === outline.key)) continue;
			shared = true;
			const ring = outline.ring.map((corner) => [...corner]);
			const sides = closeAlong(line, ring, start, end);
			if (!sides.some((side) => side.valid)) continue;
			const { key, name, area } = outline;
			options.push({ key, name, ring, area, start, end, sides });
		}
		if (!shared) return null;
		return options.sort((a, b) => a.area - b.area);
	}

	/** The "Piir:" switch while choosing a side: the sides along outline `key`. */
	setChoiceOutline(key: string): void {
		const choice = this.areaChoice;
		const chosen = choice?.options.find((option) => option.key === key);
		if (choice && chosen) this.areaChoice = { ...choice, chosen };
	}

	/**
	 * "Pool 1" or "Pool 2" (`index` 0 or 1), or a click inside it: that side becomes a border
	 * area. Refused (returns false) for an invalid side, or while `MAX_AREAS` are finished.
	 */
	chooseSide(index: number): boolean {
		const choice = this.areaChoice;
		const side = choice?.chosen.sides[index];
		if (!choice || !side?.valid || !this.canStartArea) return false;
		const { name, ring, start, end } = choice.chosen;
		const border = { name, ring, direction: side.direction, start, end };
		this.areas = [...this.areas, makeBorderArea(this.#nextId++, choice.points, border)];
		this.#resetArea();
		this.borderQuestion = null; // a start question counts as "Jäta siia"
		this.#onMeasurementsChange();
		return true;
	}

	/**
	 * "Jätka" while choosing: back to drawing, the line's end its last corner.
	 * The line is drawn freely from here: a click on the outline is a corner, and the area
	 * closes on its first corner, until the end is undone.
	 */
	continueDrawing(): void {
		const choice = this.areaChoice;
		if (!choice) return;
		this.areaPoints = choice.points;
		this.areaChoice = null;
		this.#drawnFreelyFrom = choice.points.length;
	}

	/**
	 * A click on the first corner: the last side goes back to it and the area is finished.
	 * Ignored (returns false) with fewer than 3 corners, while a side is being chosen, or
	 * when the closing side would cross another side.
	 */
	closeArea(): boolean {
		const points = this.areaPoints;
		if (!this.canCloseArea || crossesOutline(points, points[0])) return false;
		this.areas = [...this.areas, makeArea(this.#nextId++, points)];
		this.#resetArea();
		this.borderQuestion = null; // a start question counts as "Jäta siia"
		this.#onMeasurementsChange();
		return true;
	}

	/** Another note can be placed: fewer than `MAX_NOTES` are on the map. */
	get canAddNote(): boolean {
		return this.notes.length < MAX_NOTES;
	}

	/**
	 * A click in the note tool (spec 14 §5.2): the draft is placed at `point` and the tool goes
	 * back to `select`. Nothing when `MAX_NOTES` notes are on the map. A draft already there
	 * is replaced. Saves nothing: the note has no text yet.
	 */
	placeNote(point: LonLat): void {
		if (!this.canAddNote) return;
		this.draftNote = point;
		this.setTool('select');
	}

	/**
	 * "Salvesta" for the draft: with a text that isn't blank (or too long), the note is added
	 * with its ends trimmed, the draft is gone and the change saved; returns true. Otherwise
	 * false, and the draft stays.
	 */
	saveDraftNote(raw: string): boolean {
		const point = this.draftNote;
		const text = noteText(raw);
		if (point === null || text === null || !this.canAddNote) return false;
		const note = { id: this.#nextId++, point, text, created: this.#isoNow(), edited: null };
		this.notes = [...this.notes, note];
		this.draftNote = null;
		this.#onMeasurementsChange();
		return true;
	}

	/** "Loobu", Escape or a blank text on the dim layer: the draft is dropped, nothing saved. */
	cancelDraftNote(): void {
		this.draftNote = null;
	}

	/**
	 * "Salvesta" for an existing note: a new text that isn't blank sets `edited` and is saved.
	 * Returns false for a blank text or a missing note (nothing changes); true otherwise, also
	 * when the text is the same (then nothing changes).
	 */
	editNote(id: number, raw: string): boolean {
		const note = this.notes.find((n) => n.id === id);
		const text = noteText(raw);
		if (!note || text === null) return false;
		if (text === note.text) return true;
		const edited = { ...note, text, edited: this.#isoNow() };
		this.notes = this.notes.map((n) => (n === note ? edited : n));
		this.#onMeasurementsChange();
		return true;
	}

	/** "Kustuta" in a note's popup: gone at once, and saved. */
	removeNote(id: number): void {
		const notes = this.notes.filter((note) => note.id !== id);
		if (notes.length === this.notes.length) return;
		this.notes = notes;
		this.#onMeasurementsChange();
	}

	#isoNow(): string {
		return this.#now().toISOString();
	}

	/**
	 * A measuring point or a note was grabbed. Not a corner of the area being drawn while a
	 * side is being chosen: the sides would no longer fit the line.
	 */
	startDrag(handle: PointHandle): void {
		if (handle.kind === 'drawing' && this.areaChoice !== null) return;
		// A track's points come from the GPS; a dragged one would no longer match the track.
		if (handle.kind === 'lineDrawing' && this.#recording) return;
		this.drag = { handle, to: null, on: [] };
	}

	/** The grabbed point follows the pointer; `on`: the outlines it snapped onto. */
	dragTo(point: LonLat, on: readonly BorderPosition[] = []): void {
		if (this.drag) this.drag = { ...this.drag, to: point, on };
	}

	/**
	 * The grabbed point was dropped: it stays where it is, unless that makes an area's sides
	 * cross; then it goes back (returns false). A moved point of a finished line or area, or a
	 * moved note, is a change to save.
	 */
	endDrag(): boolean {
		const moved = this.#dragged;
		const drag = this.drag;
		this.drag = null;
		if (moved === null || drag === null) return true; // not moved, or the point is gone
		if (!moved.valid) return false;
		({
			measurements: this.measurements,
			linePoints: this.linePoints,
			areas: this.areas,
			areaPoints: this.areaPoints,
			notes: this.notes
		} = moved.sketch);
		const { handle } = drag;
		// The first corner of the area being drawn: where it lies now.
		if (handle.kind === 'drawing' && handle.index === 0) this.areaStartOn = drag.on;
		if (handle.kind === 'lineDrawing') {
			// Placed by hand now: never asked about at the end.
			this.#lineGps = this.#lineGps.map((gps, i) => gps && i !== handle.index);
		}
		// The user moved the first point: the start question is answered.
		const first =
			(handle.kind === 'drawing' || handle.kind === 'lineDrawing') && handle.index === 0;
		if (first && this.borderQuestion?.at === 'start') this.borderQuestion = null;
		// Not `lineDrawing` or `drawing`: the line or area being drawn isn't saved.
		const { kind } = handle;
		if (kind === 'line' || kind === 'area' || kind === 'border' || kind === 'note') {
			this.#onMeasurementsChange();
		}
		return true;
	}

	/** Escape while dragging: the point goes back. */
	cancelDrag(): void {
		this.drag = null;
	}

	/**
	 * Backspace or "Võta tagasi" while an area is being drawn: drop its last corner. While a
	 * side is being chosen: back to drawing, without the line's end.
	 */
	undoAreaPoint(): void {
		if (this.borderQuestion?.at === 'end') {
			this.borderQuestion = null; // as "Tagasi"
			return;
		}
		if (this.areaChoice !== null) {
			this.areaChoice = null;
			return;
		}
		this.areaPoints = this.areaPoints.slice(0, -1);
		if (this.areaPoints.length === 0) {
			this.areaStartOn = [];
			this.borderQuestion = null; // the first corner is gone: its question with it
		}
		// Undone below where it went on freely: it can end along the outline again.
		const freely = this.#drawnFreelyFrom;
		if (freely !== null && this.areaPoints.length < freely) this.#drawnFreelyFrom = null;
	}

	/** Escape or "Katkesta" while an area is being drawn or its side chosen: drop it. */
	cancelArea(): void {
		this.#resetArea();
		this.borderQuestion = null;
	}

	/** An area's ✕. */
	removeArea(id: number): void {
		const areas = this.areas.filter((area) => area.id !== id);
		if (areas.length === this.areas.length) return;
		this.areas = areas;
		this.hidden.delete(id); // a removed one is no longer hidden
		this.#onMeasurementsChange();
	}

	/** A line's or area's eye button: hide it on the map, or show it again. */
	toggleHidden(id: number): void {
		if (!this.hidden.delete(id)) this.hidden.add(id);
	}

	/** Every finished line and area is hidden (and there is at least one). */
	get allHidden(): boolean {
		const all = [...this.measurements, ...this.areas];
		return all.length > 0 && all.every(({ id }) => this.hidden.has(id));
	}

	/** The eye button by "Mõõtmine": hide every line and area, or show them all again. */
	setAllHidden(on: boolean): void {
		this.hidden.clear();
		if (on) for (const { id } of [...this.measurements, ...this.areas]) this.hidden.add(id);
	}

	/**
	 * "Eemalda kõik": every line and area, and the one being drawn. The notes stay (spec 14
	 * §7.3): they go one by one.
	 */
	clearMeasurements(): void {
		const had = this.measurements.length > 0 || this.areas.length > 0;
		this.#dropLinesAndAreas();
		if (had) this.#onMeasurementsChange();
	}

	/**
	 * The finished lines and areas and the notes as stored with the chat (spec 11 §4.1, spec
	 * 14 §7.1); null without a scope. The draft note isn't stored.
	 */
	savedMeasurements(): SavedMeasurements | null {
		if (this.scope === null) return null;
		return toSaved(this.scope, this.measurements, this.areas, this.notes);
	}

	/**
	 * Show the stored lines, areas and notes `raw` (unchecked), the lines and areas measured
	 * again, in place of the finished ones; only when they were measured in the scope the map
	 * shows. Leaves the zoom, `unseen`, the tool, the work in progress and the draft note
	 * alone, and saves nothing.
	 */
	restoreMeasurements(raw: unknown): void {
		if (this.scope === null || (raw as SavedMeasurements | null)?.scope !== this.scope) return;
		const restored = fromSaved(raw, () => this.#nextId++);
		if (restored === null) return;
		this.measurements = restored.measurements;
		this.areas = restored.areas;
		this.notes = restored.notes;
		this.hidden.clear();
	}

	/** Every line, area and note, the one being drawn and the draft note, without saving. */
	#dropMeasurements(): void {
		this.#dropLinesAndAreas();
		this.notes = [];
		this.draftNote = null;
	}

	/** Every line and area, and the one being drawn (a track too), without saving. */
	#dropLinesAndAreas(): void {
		this.measurements = [];
		this.#setLine([], []);
		this.#stopTrack();
		this.borderQuestion = null;
		this.areas = [];
		this.#resetArea();
		this.drag = null;
		this.hidden.clear();
	}

	/** No area is being drawn. */
	#resetArea(): void {
		this.areaPoints = [];
		this.areaStartOn = [];
		this.areaChoice = null;
		this.#drawnFreelyFrom = null;
	}

	/** The measurements as they are, without a drag. */
	#measured(): Sketch {
		return {
			measurements: this.measurements,
			linePoints: this.linePoints,
			areas: this.areas,
			areaPoints: this.areaPoints,
			notes: this.notes
		};
	}

	show(): void {
		this.open = true;
		this.unseen = false;
	}

	/** Close the panel; not while a track records (spec 15 §7.4). */
	close(): void {
		if (this.#recording) return;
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
		this.#protection.reset();
		this.#notifications.reset();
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
		this.#dropMeasurements();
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
		const first = this.#propertyUnit();
		if (first === null) return null;
		return (signal) => this.#fetchPropertyStands(first, signal);
	}

	/** In property scope, the unit the property's layers are asked for by: the smallest. */
	#propertyUnit(): string | null {
		if (this.kind !== 'property' || this.units.size === 0) return null;
		// Cadastral numbers have a fixed format, so the string order is the numeric one.
		return [...this.units].sort()[0];
	}

	/**
	 * What a land layer loads: a unit's, or a property's (by its smallest cadastral number, as
	 * the stands); null in search scope or without unit outlines.
	 */
	#landRequest<T>(fetch: LandFetch<T>): LandRequest<T> | null {
		if (this.parcel === null) return null;
		const unit = this.#unitId();
		if (unit !== null) return (signal) => fetch.unit(unit, signal);
		const first = this.#propertyUnit();
		if (first === null) return null;
		return (signal) => fetch.property(first, signal);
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
