/**
 * Who a chat entry is from: the user, Sookurg, or a map note (spec 15 §5.4: the user opened
 * a unit or property on the map without the model; never sent to the backend as is).
 */
export type MessageRole = 'user' | 'assistant' | 'map';

/** One message in the conversation history sent to the backend. */
export interface ChatMessage {
	role: 'user' | 'assistant';
	content: string;
}

/**
 * The body of POST /api/chat. Anonymous: the whole text-only history, nothing is stored.
 * Saved (logged in): only the new message; the server loads and stores the history.
 * `conversation_id: null` starts a new saved conversation (the key must be present).
 */
export type ChatRequest =
	{ messages: ChatMessage[] } | { conversation_id: string | null; message: string };

/** One register an answer's data came from, with its date notes (each kept once). */
export interface MessageSource {
	source: string;
	details: string[];
}

/** A GeoJSON FeatureCollection in EPSG:4326 (`[lon, lat]`), as the backend sends it. */
export interface FeatureCollection {
	type: 'FeatureCollection';
	features: GeoFeature[];
}

export interface GeoFeature {
	type: 'Feature';
	geometry: { type: string; coordinates: unknown } | null;
	/**
	 * `StandProperties` on stand features; `cadastral_id` on unit outlines and on the stands of
	 * a property; `MatchProperties` on search matches.
	 */
	properties: (Partial<StandProperties> & Partial<MatchProperties> & FeatureExtras) | null;
}

interface FeatureExtras {
	/** The unit a unit outline, a property's stand or a match outline belongs to. */
	cadastral_id?: string;
	/** A unit's or property's name (its address), e.g. "Kõnnu"; null if it has none. */
	name?: string | null;
	/** On the property boundary: how many cadastral units the property has. */
	unit_count?: number;
}

/** What a search match's unit outline carries (layer `matches`). */
export interface MatchProperties {
	/** The match's number in the bot's list, from 1. */
	n: number;
	municipality: string | null;
}

/** What a stand feature carries besides its polygon. */
export interface StandProperties {
	/** The stand name, e.g. "SJ286-14" or "4". */
	stand: string;
	/** The register's main species code, e.g. "MA"; null if missing. */
	main_species_code: string | null;
	/** Its name, e.g. "mänd" (the raw code if the code list doesn't know it); null if missing. */
	main_species: string | null;
	area_ha: number | null;
}

/**
 * What a `map` event carries: unit outlines (`parcel`), a property's outer boundary
 * (`property`), stands, one stand to highlight, or search matches.
 */
export type MapLayer = 'parcel' | 'property' | 'stands' | 'stand' | 'matches';

/**
 * What the map shows (spec 07 §8.1): `ky:<cadastral_id>` (one unit),
 * `kinnistu:<property>` (a whole property) or `otsing:<name>|<place>` (search matches).
 */
export type MapScope = string;

/** Something for the map panel. Never part of the history sent back to the backend. */
export interface MapEvent {
	type: 'map';
	layer: MapLayer;
	scope: MapScope;
	/** The unit, in a `ky:` scope; null for property and search events. */
	cadastral_id: string | null;
	geojson: FeatureCollection;
	/** The stand name for layer `stand`, otherwise null. */
	highlight: string | null;
	/** Layer `stand`: its unit's outline, drawn when the highlight switches the map. */
	outline: FeatureCollection | null;
}

/** Where a tool's data came from, for the sources line. Never sent back to the backend. */
export interface SourceEvent {
	type: 'source';
	/** The register, e.g. "Keskkonnaagentuur, metsaregister". */
	source: string;
	/** A short note on the data date, e.g. "inventeeritud 2012–2022"; null if there is none. */
	detail: string | null;
}

/** The kind of an opening without the model: one unit, or the whole property containing it. */
export type OpenKind = 'unit' | 'property';

/**
 * A unit or property opened on the map without the model (`GET /api/map/open/{kind}/{id}`,
 * spec 15 §5.3).
 */
export interface MapOpening {
	/** The `map` event payloads, as the SSE `map` events carry them. Unchecked: validate each. */
	events: unknown[];
	/** The map note's text, e.g. "Kaardil: kinnistu 5765750 (Surju metskond 4 · 3 katastriüksust)". */
	title: string;
	/** As the answer's `source` events. */
	citations: { source: string; detail: string | null }[];
}

/** Saved mode only, always the first event: the conversation this turn is stored in. */
export interface ConversationEvent {
	type: 'conversation';
	id: string;
	title: string;
}

/** Events streamed by POST /api/chat. Unknown event types are ignored by the client. */
export type ChatEvent =
	| ConversationEvent
	| { type: 'text'; delta: string }
	| { type: 'status'; message: string }
	| MapEvent
	| SourceEvent
	| { type: 'error'; message: string }
	| { type: 'done' };

/** A raw Server-Sent Event: the `event:` name and the joined `data:` lines. */
export interface SseEvent {
	event: string;
	data: string;
}
