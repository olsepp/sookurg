/**
 * Maa- ja Ruumiamet basemap tiles: the only thing the browser loads from outside the backend.
 *
 * Web Mercator (`@GMC`, EPSG:3857), zoom 0–18. The service counts tile rows from the bottom
 * (TMS), which is OpenLayers' `{-y}` placeholder; with a plain `{y}` every tile comes back
 * empty. Details: docs/data-notes.md §5.
 */
const TILES = 'https://tiles.maaamet.ee/tm/tms/1.0.0';

export const BASEMAP_ATTRIBUTION = 'Aluskaart: Maa- ja Ruumiamet';
export const BASEMAP_MAX_ZOOM = 18;

export type BasemapId = 'map' | 'photo';

export interface Basemap {
	id: BasemapId;
	/** Button text in the basemap switch. */
	label: string;
	/** Tile URL templates, bottom layer first. */
	urls: string[];
}

export const BASEMAPS: Basemap[] = [
	{ id: 'map', label: 'Kaart', urls: [`${TILES}/kaart@GMC/{z}/{x}/{-y}.png`] },
	{
		id: 'photo',
		label: 'Ortofoto',
		// The orthophoto with place names and roads drawn over it.
		urls: [`${TILES}/foto@GMC/{z}/{x}/{-y}.jpg`, `${TILES}/hybriid@GMC/{z}/{x}/{-y}.png`]
	}
];

export const DEFAULT_BASEMAP: BasemapId = 'map';
