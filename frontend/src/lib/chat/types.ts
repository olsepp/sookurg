/** One message in the conversation history sent to the backend. */
export interface ChatMessage {
	role: 'user' | 'assistant';
	content: string;
}

/** A GeoJSON FeatureCollection in EPSG:4326 (`[lon, lat]`), as the backend sends it. */
export interface FeatureCollection {
	type: 'FeatureCollection';
	features: GeoFeature[];
}

export interface GeoFeature {
	type: 'Feature';
	geometry: { type: string; coordinates: unknown } | null;
	/** `stand` (the stand name) on stand features, `cadastral_id` on the parcel feature. */
	properties: { stand?: string; cadastral_id?: string } | null;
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

/** Events streamed by POST /api/chat. Unknown event types are ignored by the client. */
export type ChatEvent =
	| { type: 'text'; delta: string }
	| { type: 'status'; message: string }
	| MapEvent
	| { type: 'error'; message: string }
	| { type: 'done' };

/** A raw Server-Sent Event: the `event:` name and the joined `data:` lines. */
export interface SseEvent {
	event: string;
	data: string;
}
