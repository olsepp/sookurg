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
	/** `StandProperties` on stand features, `cadastral_id` on the parcel feature. */
	properties: (Partial<StandProperties> & { cadastral_id?: string }) | null;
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

/** What a `map` event carries: the parcel boundary, all its stands, or one stand to highlight. */
export type MapLayer = 'parcel' | 'stands' | 'stand';

/** Something for the map panel. Never part of the history sent back to the backend. */
export interface MapEvent {
	type: 'map';
	layer: MapLayer;
	cadastral_id: string;
	geojson: FeatureCollection;
	/** The stand name for layer `stand`, otherwise null. */
	highlight: string | null;
}

/** Where a tool's data came from, for the sources line. Never sent back to the backend. */
export interface SourceEvent {
	type: 'source';
	/** The register, e.g. "Keskkonnaagentuur, metsaregister". */
	source: string;
	/** A short note on the data date, e.g. "inventeeritud 2012–2022"; null if there is none. */
	detail: string | null;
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
