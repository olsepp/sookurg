import { describe, expect, it } from 'vitest';
import type { FeatureCollection, MapEvent, MapLayer } from '../chat/types';
import { toMapEvent } from '../chat/api';
import { fromLonLat } from 'ol/proj';
import {
	distanceMeters as distance,
	makeArea,
	makeLine,
	MAX_LINE_POINTS,
	outlinesOf,
	snap,
	type LonLat,
	type Outline
} from './measure';
import { MAX_NOTES } from './notes';
import type { NotificationCollection, NotificationGroup } from './notifications';
import type { ProtectionCollection, ProtectionRelation } from './protection';
import { MapState } from './state.svelte';
import { borderCandidates, MAX_TRACK_POINTS } from './track';

const A = '21401:001:0123';
const B = '10501:001:0003';

function collection(...names: string[]): FeatureCollection {
	return {
		type: 'FeatureCollection',
		features: names.map((stand) => ({
			type: 'Feature',
			geometry: { type: 'Polygon', coordinates: [] },
			properties: { stand }
		}))
	};
}

function event(layer: MapLayer, cadastral_id = A, geojson = collection('x')): MapEvent {
	const highlight = layer === 'stand' ? (geojson.features[0]?.properties?.stand ?? null) : null;
	return {
		type: 'map',
		layer,
		scope: `ky:${cadastral_id}`,
		cadastral_id,
		geojson,
		highlight,
		outline: null
	};
}

/** A fake `fetchStands` whose requests the test answers by hand. */
function fakeFetchStands() {
	const calls: {
		id: string;
		signal?: AbortSignal;
		resolve: (stands: FeatureCollection) => void;
		reject: (error: Error) => void;
	}[] = [];
	const fetchStands = (id: string, signal?: AbortSignal) =>
		new Promise<FeatureCollection>((resolve, reject) => {
			calls.push({ id, signal, resolve, reject });
		});
	return { calls, fetchStands };
}

/** A fake protection fetcher whose requests the test answers by hand. */
function fakeFetchProtection() {
	const calls: {
		id: string;
		signal?: AbortSignal;
		resolve: (protection: ProtectionCollection) => void;
		reject: (error: Error) => void;
	}[] = [];
	const fetchProtection = (id: string, signal?: AbortSignal) =>
		new Promise<ProtectionCollection>((resolve, reject) => {
			calls.push({ id, signal, resolve, reject });
		});
	return { calls, fetchProtection };
}

/** Protection features with these relations. */
function protection(...relations: ProtectionRelation[]): ProtectionCollection {
	return {
		type: 'FeatureCollection',
		features: relations.map((relation) => ({
			type: 'Feature',
			geometry: { type: 'Polygon', coordinates: [] },
			properties: {
				kind: 'protected_area',
				label: 'looduskaitseala',
				name: 'Luitemaa looduskaitseala',
				relation,
				distance_m: relation === 'nearby' ? 20 : 0,
				overlap_pct: relation === 'overlaps' ? 99.7 : 0
			}
		}))
	};
}

/** A fake notification fetcher whose requests the test answers by hand. */
function fakeFetchNotifications() {
	const calls: {
		id: string;
		signal?: AbortSignal;
		resolve: (notifications: NotificationCollection) => void;
		reject: (error: Error) => void;
	}[] = [];
	const fetchNotifications = (id: string, signal?: AbortSignal) =>
		new Promise<NotificationCollection>((resolve, reject) => {
			calls.push({ id, signal, resolve, reject });
		});
	return { calls, fetchNotifications };
}

/** Answers no protection or notification request: for the tests about something else. */
const quiet = {
	unit: fakeFetchProtection().fetchProtection,
	notifications: fakeFetchNotifications().fetchNotifications
};

/** Let the awaiting `#loadStands` continue. */
const settle = () => new Promise((resolve) => setTimeout(resolve));

/** A map with unit `id`'s outline; `onMeasurementsChange` is told of measurement changes. */
function withParcel(id = A, onMeasurementsChange?: () => void) {
	const fake = fakeFetchStands();
	const map = new MapState(fake.fetchStands, undefined, quiet, onMeasurementsChange);
	map.apply(event('parcel', id));
	return { map, calls: fake.calls };
}

describe('MapState.apply', () => {
	it('starts empty and closed', () => {
		const map = new MapState(fakeFetchStands().fetchStands);
		expect(map.hasContent).toBe(false);
		expect(map.open).toBe(false);
		expect(map.unseen).toBe(false);
		expect(map.fitTarget).toBeNull();
	});

	it('takes a parcel without opening the panel', () => {
		const parcel = collection('p');
		const map = new MapState(fakeFetchStands().fetchStands);
		map.apply(event('parcel', A, parcel));

		expect(map.scope).toBe(`ky:${A}`);
		expect(map.parcel).toBe(parcel);
		expect(map.hasContent).toBe(true);
		expect(map.fitTarget).toBe('parcel');
		expect(map.open).toBe(false); // map events never open the panel
		expect(map.unseen).toBe(true);
	});

	it('replaces the parcel geometry for the same id and keeps the rest', () => {
		const { map } = withParcel();
		const stands = collection('1', '2');
		map.apply(event('stands', A, stands));
		map.apply(event('stand', A, collection('1')));

		const again = collection('p2');
		map.apply(event('parcel', A, again));
		expect(map.parcel).toBe(again);
		expect(map.stands).toBe(stands);
		expect(map.standsVisible).toBe(true);
		expect(map.highlight?.name).toBe('1');
		expect(map.fitTarget).toBe('parcel');
	});

	it('replaces everything for a different parcel', () => {
		const { map } = withParcel();
		map.apply(event('stands'));
		map.apply(event('stand'));

		const other = collection('p');
		map.apply(event('parcel', B, other));
		expect(map.scope).toBe(`ky:${B}`);
		expect(map.parcel).toBe(other);
		expect(map.stands).toBeNull();
		expect(map.highlight).toBeNull();
		expect(map.standsVisible).toBe(false);
		expect(map.standsStatus).toBe('idle');
	});

	it('shows the stands the bot listed and ticks the checkbox', () => {
		const { map, calls } = withParcel();
		const stands = collection('1', '2');
		map.apply(event('stands', A, stands));

		expect(map.stands).toBe(stands);
		expect(map.standsVisible).toBe(true);
		expect(map.fitTarget).toBe('stands');
		expect(calls).toHaveLength(0);
	});

	it('resets first when stands arrive for another parcel', () => {
		const { map } = withParcel();
		map.apply(event('stand'));

		map.apply(event('stands', B));
		expect(map.scope).toBe(`ky:${B}`);
		expect(map.parcel).toBeNull(); // the old boundary is gone
		expect(map.highlight).toBeNull();
		expect(map.standsVisible).toBe(true);
	});

	it('highlights a stand with its own geometry, also without stands or parcel', () => {
		const map = new MapState(fakeFetchStands().fetchStands);
		const stand = collection('SJ286-14');
		map.apply(event('stand', A, stand));

		expect(map.highlight).toEqual({ name: 'SJ286-14', geojson: stand });
		expect(map.stands).toBeNull();
		expect(map.standsVisible).toBe(false);
		expect(map.hasContent).toBe(true);
		expect(map.fitTarget).toBe('stand');
	});

	it('resets first when a stand arrives for another parcel', () => {
		const { map } = withParcel();
		map.apply(event('stands'));

		map.apply(event('stand', B, collection('4')));
		expect(map.scope).toBe(`ky:${B}`);
		expect(map.parcel).toBeNull();
		expect(map.stands).toBeNull();
		expect(map.standsVisible).toBe(false);
		expect(map.highlight?.name).toBe('4');
	});
});

describe('MapState panel', () => {
	it('marks changes as unseen only while the panel is closed', () => {
		const { map } = withParcel();
		expect(map.unseen).toBe(true);

		map.show();
		expect(map.open).toBe(true);
		expect(map.unseen).toBe(false);
		map.apply(event('stand'));
		expect(map.unseen).toBe(false);

		map.close();
		expect(map.open).toBe(false);
		expect(map.hasContent).toBe(true); // closing keeps the content
		map.apply(event('parcel', B));
		expect(map.unseen).toBe(true);
		expect(map.open).toBe(false);
	});

	it('hands out each fit target once', () => {
		const { map } = withParcel();
		expect(map.fitTarget).toBe('parcel');
		map.consumeFit();
		expect(map.fitTarget).toBeNull();

		map.show();
		map.close();
		expect(map.fitTarget).toBeNull(); // unrelated changes don't zoom
		map.apply(event('stand'));
		expect(map.fitTarget).toBe('stand');
	});

	it('clear() empties the map and closes the panel', async () => {
		const { map, calls } = withParcel();
		map.apply(event('stand'));
		map.show();
		map.setStandsVisible(true);
		map.clear();

		expect(calls[0].signal?.aborted).toBe(true);
		expect(map.scope).toBeNull();
		expect(map.hasContent).toBe(false);
		expect(map.open).toBe(false);
		expect(map.unseen).toBe(false);
		expect(map.fitTarget).toBeNull();
		expect(map.standsVisible).toBe(false);
		expect(map.standsStatus).toBe('idle');

		// The late answer of the old conversation changes nothing.
		calls[0].resolve(collection('1'));
		await settle();
		expect(map.stands).toBeNull();
		expect(map.standsStatus).toBe('idle');
	});
});

describe('MapState "Eraldised" checkbox', () => {
	it('does nothing without a parcel', () => {
		const fake = fakeFetchStands();
		const map = new MapState(fake.fetchStands);
		map.setStandsVisible(true);
		expect(map.standsVisible).toBe(false);
		expect(fake.calls).toHaveLength(0);
	});

	it('loads the stands of the current parcel when they are missing', async () => {
		const { map, calls } = withParcel();
		map.consumeFit();
		map.setStandsVisible(true);

		expect(calls.map((c) => c.id)).toEqual([A]);
		expect(map.standsStatus).toBe('loading');
		expect(map.standsVisible).toBe(true);
		expect(map.fitTarget).toBeNull();

		const stands = collection('1', '2');
		calls[0].resolve(stands);
		await settle();
		expect(map.stands).toBe(stands);
		expect(map.standsStatus).toBe('idle');
		expect(map.standsVisible).toBe(true);
		expect(map.fitTarget).toBe('stands');
	});

	it('hides and shows loaded stands without another request', () => {
		const { map, calls } = withParcel();
		const stands = collection('1');
		map.apply(event('stands', A, stands));
		map.consumeFit();

		map.setStandsVisible(false);
		expect(map.standsVisible).toBe(false);
		expect(map.stands).toBe(stands); // the data stays
		expect(map.fitTarget).toBeNull();

		map.setStandsVisible(true);
		expect(map.standsVisible).toBe(true);
		expect(map.fitTarget).toBe('stands');
		expect(calls).toHaveLength(0);
	});

	it('unticks and remembers a parcel without stands', async () => {
		const { map, calls } = withParcel();
		map.setStandsVisible(true);
		calls[0].resolve(collection());
		await settle();

		expect(map.standsStatus).toBe('empty');
		expect(map.standsVisible).toBe(false);
		expect(map.stands).toBeNull();

		map.setStandsVisible(true); // the checkbox is disabled; even so, no new request
		expect(calls).toHaveLength(1);
		expect(map.standsVisible).toBe(false);
	});

	it('unticks on failure and retries on the next tick', async () => {
		const { map, calls } = withParcel();
		map.setStandsVisible(true);
		calls[0].reject(new Error('503'));
		await settle();

		expect(map.standsStatus).toBe('error');
		expect(map.standsVisible).toBe(false);

		map.setStandsVisible(true);
		expect(calls).toHaveLength(2);
		expect(map.standsStatus).toBe('loading');
		calls[1].resolve(collection('1'));
		await settle();
		expect(map.standsStatus).toBe('idle');
		expect(map.standsVisible).toBe(true);
		expect(map.stands?.features).toHaveLength(1);
	});

	it('keeps the data but not the tick when unticked while loading', async () => {
		const { map, calls } = withParcel();
		map.consumeFit();
		map.setStandsVisible(true);
		map.setStandsVisible(false);
		expect(map.standsStatus).toBe('loading');

		map.setStandsVisible(true); // ticking again doesn't start a second request
		map.setStandsVisible(false);
		expect(calls).toHaveLength(1);

		calls[0].resolve(collection('1'));
		await settle();
		expect(map.stands?.features).toHaveLength(1);
		expect(map.standsVisible).toBe(false);
		expect(map.fitTarget).toBeNull();
	});

	it('ignores a late response for a parcel that is no longer current', async () => {
		const { map, calls } = withParcel(A);
		map.setStandsVisible(true);

		map.apply(event('parcel', B));
		expect(calls[0].signal?.aborted).toBe(true);
		expect(map.standsStatus).toBe('idle');
		expect(map.standsVisible).toBe(false);

		calls[0].resolve(collection('old-1', 'old-2'));
		await settle();
		expect(map.scope).toBe(`ky:${B}`);
		expect(map.stands).toBeNull();
		expect(map.standsStatus).toBe('idle');
		expect(map.standsVisible).toBe(false);
	});

	it('ignores a late failure for a parcel that is no longer current', async () => {
		const { map, calls } = withParcel(A);
		map.setStandsVisible(true);
		map.apply(event('parcel', B));
		map.setStandsVisible(true); // a new request for B

		calls[0].reject(new Error('aborted'));
		await settle();
		expect(map.standsStatus).toBe('loading');
		expect(map.standsVisible).toBe(true);

		const stands = collection('b-1');
		calls[1].resolve(stands);
		await settle();
		expect(calls.map((c) => c.id)).toEqual([A, B]);
		expect(map.stands).toBe(stands);
	});

	it("prefers the bot's own list over a running request", async () => {
		const { map, calls } = withParcel();
		map.setStandsVisible(true);
		const listed = collection('1', '2', '3');
		map.apply(event('stands', A, listed));

		expect(calls[0].signal?.aborted).toBe(true);
		expect(map.standsStatus).toBe('idle');

		calls[0].resolve(collection());
		await settle();
		expect(map.stands).toBe(listed);
		expect(map.standsStatus).toBe('idle');
		expect(map.standsVisible).toBe(true);
	});
});

describe('MapState.focusStand', () => {
	it('highlights every stand with the name, zooms to it and opens the panel', () => {
		const map = new MapState();
		map.apply(event('stands', A, collection('SJ1-1', '13', '13')));
		map.consumeFit();

		map.focusStand('13');
		expect(map.highlight?.name).toBe('13');
		expect(map.highlight?.geojson.features).toHaveLength(2);
		expect(map.fitTarget).toBe('stand');
		expect(map.open).toBe(true);
		expect(map.unseen).toBe(false);
	});

	it('does nothing for a name that is not loaded', () => {
		const map = new MapState();
		map.apply(event('stands', A, collection('SJ1-1')));
		map.consumeFit();

		map.focusStand('SJ1-2');
		expect(map.highlight).toBeNull();
		expect(map.fitTarget).toBeNull();
		expect(map.open).toBe(false);

		new MapState().focusStand('SJ1-1'); // no stands at all: no error
	});

	it('knows the names of the loaded stands', () => {
		const map = new MapState();
		expect([...map.standNames]).toEqual([]);
		map.apply(event('stands', A, collection('SJ1-1', '4', '4')));
		expect([...map.standNames]).toEqual(['SJ1-1', '4']);
		map.apply(event('parcel', B));
		expect([...map.standNames]).toEqual([]);
	});
});

describe('MapState highlight from the map', () => {
	it('highlights a clicked stand without zooming or touching the panel', () => {
		const map = new MapState();
		map.apply(event('stands', A, collection('SJ1-1', '4', '4')));
		map.consumeFit();

		expect(map.highlightStand('4')).toBe(true);
		expect(map.highlight?.name).toBe('4');
		expect(map.highlight?.geojson.features).toHaveLength(2);
		expect(map.fitTarget).toBeNull();
		expect(map.open).toBe(false);

		expect(map.highlightStand('SJ1-9')).toBe(false); // unknown: the highlight stays
		expect(map.highlight?.name).toBe('4');
	});

	it('clears the highlight and leaves the rest', () => {
		const map = new MapState();
		map.apply(event('stands', A, collection('SJ1-1')));
		map.apply(event('stand', A, collection('SJ1-1')));
		map.consumeFit();

		map.clearHighlight();
		expect(map.highlight).toBeNull();
		expect(map.stands?.features).toHaveLength(1);
		expect(map.scope).toBe(`ky:${A}`);
		expect(map.fitTarget).toBeNull();
	});
});

// --- Scopes (spec 07 §8) -----------------------------------------------------------------

const PROPERTY = 'kinnistu:149838';
const SEARCH = 'otsing:Kõnnu|Tõrva';
const U1 = '28401:001:0640';
const U2 = '35402:002:0664';

/** Unit outlines, each with its cadastral number. */
function units(...ids: string[]): FeatureCollection {
	return {
		type: 'FeatureCollection',
		features: ids.map((cadastral_id) => ({
			type: 'Feature',
			geometry: { type: 'Polygon', coordinates: [] },
			properties: { cadastral_id }
		}))
	};
}

/** A property's stands: `[unit, name]` pairs. */
function unitStands(...stands: [string, string][]): FeatureCollection {
	return {
		type: 'FeatureCollection',
		features: stands.map(([cadastral_id, stand]) => ({
			type: 'Feature',
			geometry: { type: 'Polygon', coordinates: [] },
			properties: { cadastral_id, stand }
		}))
	};
}

function scoped(layer: MapLayer, scope: string, geojson: FeatureCollection): MapEvent {
	const highlight = layer === 'stand' ? (geojson.features[0]?.properties?.stand ?? null) : null;
	const cadastral_id = scope.startsWith('ky:') ? scope.slice(3) : null;
	return { type: 'map', layer, scope, cadastral_id, geojson, highlight, outline: null };
}

/** A property with units U1 and U2 and its boundary on the map. */
function withProperty() {
	const fake = fakeFetchStands();
	const property = fakeFetchStands();
	const map = new MapState(fake.fetchStands, property.fetchStands, {
		property: fakeFetchProtection().fetchProtection
	});
	map.apply(scoped('parcel', PROPERTY, units(U1, U2)));
	map.apply(scoped('property', PROPERTY, collection('boundary')));
	return { map, calls: fake.calls, propertyCalls: property.calls };
}

describe('MapState scopes', () => {
	it('keeps the events of one property together', () => {
		const { map } = withProperty();
		const stands = unitStands([U1, '1'], [U2, '1']);
		map.apply(scoped('stands', PROPERTY, stands));

		expect(map.scope).toBe(PROPERTY);
		expect(map.kind).toBe('property');
		expect([...map.units]).toEqual([U1, U2]);
		expect(map.property?.features).toHaveLength(1);
		expect(map.stands).toBe(stands);
		expect(map.standsVisible).toBe(true);
		expect(map.fitTarget).toBe('stands');
	});

	it('stays on the property for a stand highlight of one of its units', () => {
		const { map } = withProperty();
		const parcel = map.parcel;
		map.apply(scoped('stand', `ky:${U2}`, unitStands([U2, '4'])));

		expect(map.scope).toBe(PROPERTY);
		expect(map.parcel).toBe(parcel);
		expect(map.property).not.toBeNull();
		expect(map.highlight?.name).toBe('4');
		expect(map.fitTarget).toBe('stand');
	});

	it.each(['parcel', 'stands'] as const)(
		'switches to the unit for a %s event of one of its units',
		(layer) => {
			const { map } = withProperty();
			map.apply(scoped(layer, `ky:${U1}`, units(U1)));
			expect(map.scope).toBe(`ky:${U1}`);
			expect(map.kind).toBe('unit');
			expect(map.property).toBeNull();
		}
	);

	it('switches for a stand of a unit outside the property, and draws its unit', () => {
		const { map } = withProperty();
		const outline = units(A);
		map.apply({ ...scoped('stand', `ky:${A}`, collection('SJ286-14')), outline });

		expect(map.scope).toBe(`ky:${A}`);
		expect(map.parcel).toBe(outline);
		expect(map.property).toBeNull();
		expect(map.highlight?.name).toBe('SJ286-14');
	});

	it("keeps the unit's own outline when a stand highlight brings one too", () => {
		const { map } = withParcel();
		const parcel = map.parcel;
		map.apply({ ...event('stand', A, collection('1')), outline: units(A) });
		expect(map.parcel).toBe(parcel);
	});

	it('shows search matches and switches to a property after them', () => {
		const map = new MapState(fakeFetchStands().fetchStands);
		const matches = units(U1, A);
		map.apply(scoped('matches', SEARCH, matches));

		expect(map.kind).toBe('search');
		expect(map.matches).toBe(matches);
		expect(map.hasContent).toBe(true);
		expect(map.fitTarget).toBe('matches');

		map.apply(scoped('parcel', PROPERTY, units(U1, U2)));
		expect(map.scope).toBe(PROPERTY);
		expect(map.matches).toBeNull();
	});

	it('takes old events without a scope as one unit', () => {
		const map = new MapState(fakeFetchStands().fetchStands);
		const old = { layer: 'parcel', cadastral_id: A, geojson: units(A), highlight: null };
		map.apply(toMapEvent(old)!);
		expect(map.scope).toBe(`ky:${A}`);
		expect([...map.units]).toEqual([A]);
	});
});

describe('MapState layer checkboxes', () => {
	it('hides the property and unit outlines without dropping them', () => {
		const { map } = withProperty();
		map.consumeFit();
		map.propertyVisible = false;
		map.unitsVisible = false;

		expect(map.property).not.toBeNull();
		expect(map.parcel).not.toBeNull();
		expect(map.fitTarget).toBeNull();
	});

	it('turns every layer back to its default when the scope switches', () => {
		const { map } = withProperty();
		map.apply(scoped('stands', PROPERTY, unitStands([U1, '1'])));
		map.propertyVisible = false;
		map.unitsVisible = false;

		map.apply(scoped('parcel', `ky:${A}`, units(A)));
		expect(map.propertyVisible).toBe(true);
		expect(map.unitsVisible).toBe(true);
		expect(map.standsVisible).toBe(false);
	});
});

describe('MapState "Eraldised" checkbox per scope', () => {
	it("loads a property's stands by its smallest cadastral number", () => {
		const fake = fakeFetchStands();
		const property = fakeFetchStands();
		const map = new MapState(fake.fetchStands, property.fetchStands);
		map.apply(scoped('parcel', PROPERTY, units(U2, U1)));

		expect(map.canLoadStands).toBe(true);
		map.setStandsVisible(true);
		expect(property.calls.map((c) => c.id)).toEqual([U1]);
		expect(fake.calls).toHaveLength(0);
	});

	it("loads one unit's stands in unit scope", () => {
		const { map, calls } = withParcel();
		expect(map.canLoadStands).toBe(true);
		map.setStandsVisible(true);
		expect(calls.map((c) => c.id)).toEqual([A]);
	});

	it('is off in search scope and for a property without outlines', () => {
		const fake = fakeFetchStands();
		const map = new MapState(fake.fetchStands, fake.fetchStands);
		map.apply(scoped('matches', SEARCH, units(U1)));
		expect(map.canLoadStands).toBe(false);
		map.setStandsVisible(true);
		expect(map.standsVisible).toBe(false);

		map.apply(scoped('property', PROPERTY, collection('boundary')));
		expect(map.canLoadStands).toBe(false);
		expect(fake.calls).toHaveLength(0);
	});
});

describe('MapState stands of several units', () => {
	it("highlights only the given unit's stand with a shared name", () => {
		const { map } = withProperty();
		map.apply(scoped('stands', PROPERTY, unitStands([U1, '1'], [U2, '1'], [U2, '2'])));
		map.consumeFit();

		map.focusStand('1', U2);
		expect(map.highlight?.geojson.features.map((f) => f.properties?.cadastral_id)).toEqual([U2]);
		expect(map.fitTarget).toBe('stand');

		expect(map.highlightStand('2', U1)).toBe(false); // U1 has no stand 2
		expect(map.highlightStand('1')).toBe(true); // without a unit: every stand named 1
		expect(map.highlight?.geojson.features).toHaveLength(2);
	});

	it("takes a unit's own stands, which carry no cadastral number, as that unit's", () => {
		const map = new MapState();
		map.apply(event('stands', A, collection('4')));
		expect(map.standUnit(undefined)).toBe(A);
		expect(map.standUnit(U1)).toBe(U1);
		expect(map.highlightStand('4', A)).toBe(true);
		expect(map.highlightStand('4', U1)).toBe(false);
	});

	it('knows no unit for a stand without its own number outside a unit scope', () => {
		const { map } = withProperty();
		expect(map.standUnit(null)).toBeNull();
	});
});

describe('MapState measuring tool', () => {
	const P1: [number, number] = [26, 58];
	const P2: [number, number] = [26, 58.01];
	const P3: [number, number] = [26.01, 58];

	/** `count` finished lines from P1 to P2. */
	function measured(map: MapState, count: number) {
		for (let i = 0; i < count; i++) {
			map.addLinePoint(P1);
			map.addLinePoint(P2);
		}
	}

	it('hides lines one by one, and keeps them listed, saved and hidden through the tools', () => {
		const changes: number[] = [];
		const { map } = withParcel(A, () => changes.push(1));
		map.setTool('measure');
		measured(map, 2);
		const [first, second] = map.measurements;
		changes.length = 0;

		map.toggleHidden(first.id);
		expect([...map.hidden]).toEqual([first.id]);
		expect(map.measurements).toHaveLength(2); // still listed
		expect(changes).toEqual([]); // nothing to save: hiding is only the view
		expect(map.allHidden).toBe(false);

		map.setTool('area');
		map.setTool('measure');
		measured(map, 1); // a new line shows
		expect([...map.hidden]).toEqual([first.id]);

		map.toggleHidden(first.id);
		expect(map.hidden.size).toBe(0);
		map.toggleHidden(second.id);
		map.removeMeasurement(second.id);
		expect(map.hidden.size).toBe(0);
	});

	it('hides every line and area at once, and shows them all again', () => {
		const { map } = withParcel();
		map.setTool('measure');
		measured(map, 2);
		expect(map.allHidden).toBe(false);

		map.setAllHidden(true);
		expect(map.allHidden).toBe(true);
		expect(map.hidden.size).toBe(2);
		map.setAllHidden(false);
		expect(map.hidden.size).toBe(0);
	});

	it('shows hidden measurements again when the scope switches or the chat is new', () => {
		const { map } = withParcel();
		map.setTool('measure');
		measured(map, 1);
		map.setAllHidden(true);
		map.apply(event('parcel', B));
		expect(map.hidden.size).toBe(0);
		expect(map.allHidden).toBe(false); // nothing to hide

		map.setTool('measure');
		measured(map, 1);
		map.setAllHidden(true);
		map.clear();
		expect(map.hidden.size).toBe(0);
	});

	it('starts in the select tool, in metres, without lines', () => {
		const map = new MapState(fakeFetchStands().fetchStands);
		expect(map.tool).toBe('select');
		expect(map.measureUnit).toBe('m');
		expect(map.measurements).toEqual([]);
		expect(map.linePoints).toEqual([]);
	});

	it('finishes a line with every second click and keeps the earlier ones', () => {
		const { map } = withParcel();
		map.setTool('measure');
		map.addLinePoint(P1);
		expect(map.linePoints).toEqual([P1]);
		expect(map.measurements).toEqual([]);

		map.addLinePoint(P2);
		map.addLinePoint(P1);
		map.addLinePoint(P3);
		expect(map.linePoints).toEqual([]);
		expect(map.measurements.map(({ points }) => points)).toEqual([
			[P1, P2],
			[P1, P3]
		]);
		expect(map.measurements[0].meters).toBeCloseTo(1112, 0);
		expect(map.measurements[1].meters).toBeCloseTo(589, 0);
		expect(new Set(map.measurements.map((line) => line.id)).size).toBe(2);
	});

	it('holds at most five lines and starts none while full', () => {
		const { map } = withParcel();
		measured(map, 5);
		expect(map.canStartMeasurement).toBe(false);

		map.addLinePoint(P3);
		expect(map.linePoints).toEqual([]);
		expect(map.measurements).toHaveLength(5);

		map.removeMeasurement(map.measurements[2].id);
		expect(map.measurements).toHaveLength(4);
		expect(map.canStartMeasurement).toBe(true);
		map.addLinePoint(P3);
		expect(map.linePoints).toEqual([P3]);
	});

	it('finishes the line being drawn as the fifth', () => {
		const { map } = withParcel();
		measured(map, 4);
		map.addLinePoint(P1);
		map.addLinePoint(P3);
		expect(map.measurements).toHaveLength(5);
	});

	it('removes one line by its ✕ and keeps the others in order', () => {
		const { map } = withParcel();
		measured(map, 3);
		const [first, second, third] = map.measurements;
		map.removeMeasurement(second.id);
		expect(map.measurements).toEqual([first, third]);
	});

	it('removes every line and the one being drawn', () => {
		const { map } = withParcel();
		measured(map, 2);
		map.addLinePoint(P3);
		map.clearMeasurements();
		expect(map.measurements).toEqual([]);
		expect(map.linePoints).toEqual([]);
	});

	it('cancels only the line being drawn', () => {
		const { map } = withParcel();
		measured(map, 1);
		map.addLinePoint(P3);
		map.cancelLine();
		expect(map.linePoints).toEqual([]);
		expect(map.measurements).toHaveLength(1);
	});

	it('keeps finished lines in the select tool, but not the line being drawn', () => {
		const { map } = withParcel();
		map.setTool('measure');
		measured(map, 2);
		map.addLinePoint(P3);
		map.setTool('select');
		expect(map.measurements).toHaveLength(2);
		expect(map.linePoints).toEqual([]);
	});

	it('keeps the lines, the tool and the unit while the panel is closed', () => {
		const { map } = withParcel();
		map.show();
		map.setTool('measure');
		map.measureUnit = 'km';
		measured(map, 2);
		map.close();
		map.show();

		expect(map.measurements).toHaveLength(2);
		expect(map.tool).toBe('measure');
		expect(map.measureUnit).toBe('km');
	});

	it('snaps by default, and keeps the choice through a scope switch and a new conversation', () => {
		const { map } = withParcel();
		expect(map.snapping).toBe(true);

		map.snapping = false;
		map.apply(event('parcel', B));
		expect(map.scope).toBe(`ky:${B}`);
		expect(map.snapping).toBe(false);
		map.clear();
		expect(map.snapping).toBe(false);
	});

	it('keeps the lines for events of the same scope, drops them when the scope switches', () => {
		const { map } = withParcel();
		measured(map, 2);
		map.addLinePoint(P3);

		map.apply(event('stands'));
		expect(map.measurements).toHaveLength(2);
		expect(map.linePoints).toEqual([P3]);

		map.apply(event('parcel', B));
		expect(map.measurements).toEqual([]);
		expect(map.linePoints).toEqual([]);
	});

	it('a new conversation drops the lines and goes back to the select tool', () => {
		const { map } = withParcel();
		map.setTool('measure');
		map.measureUnit = 'km';
		measured(map, 1);
		map.clear();

		expect(map.measurements).toEqual([]);
		expect(map.tool).toBe('select');
		expect(map.measureUnit).toBe('km'); // a preference, not part of the map
	});
});

describe('MapState multi-point line tool (spec 12)', () => {
	const P1: LonLat = [26, 58];
	const P2: LonLat = [26, 58.01];
	const P3: LonLat = [26.01, 58.01];
	const P4: LonLat = [26.01, 58];

	function drawing(...points: LonLat[]) {
		const changes: number[] = [];
		const { map } = withParcel(A, () => changes.push(1));
		map.chooseLineTool('path');
		for (const p of points) map.addLinePoint(p);
		return { map, changes };
	}

	it('remembers the line tool, by default the straight line', () => {
		const { map } = withParcel();
		expect(map.lineTool).toBe('measure');
		map.chooseLineTool('path');
		expect(map.lineTool).toBe('path');
		expect(map.tool).toBe('path');
		map.setTool('select');
		expect(map.lineTool).toBe('path');
	});

	it('adds up points and finishes a line of 2 or more', () => {
		const { map, changes } = drawing(P1);
		expect(map.canFinishLine).toBe(false);
		expect(map.finishLine()).toBe(false);
		expect(map.linePoints).toEqual([P1]);
		expect(map.measurements).toEqual([]);

		map.addLinePoint(P2);
		map.addLinePoint(P3);
		expect(map.linePoints).toEqual([P1, P2, P3]);
		expect(map.measurements).toEqual([]); // not finished by the second point
		expect(changes).toEqual([]); // nor saved while placing points
		expect(map.canFinishLine).toBe(true);

		expect(map.finishLine()).toBe(true);
		expect(map.linePoints).toEqual([]);
		expect(map.measurements).toHaveLength(1);
		expect(map.measurements[0]).toEqual(makeLine(map.measurements[0].id, [P1, P2, P3]));
		expect(map.measurements[0].segments).toHaveLength(2);
		expect(changes).toEqual([1]);
		expect(map.tool).toBe('path'); // ready for the next one
	});

	it('undoes points down to none, and cancels the line', () => {
		const { map } = drawing(P1, P2, P3);
		map.undoLinePoint();
		expect(map.linePoints).toEqual([P1, P2]);
		map.undoLinePoint();
		map.undoLinePoint();
		expect(map.linePoints).toEqual([]);
		map.undoLinePoint();
		expect(map.linePoints).toEqual([]);

		map.addLinePoint(P4);
		map.addLinePoint(P1);
		map.cancelLine();
		expect(map.linePoints).toEqual([]);
		expect(map.measurements).toEqual([]);
	});

	it('takes at most MAX_LINE_POINTS points, and can still be finished', () => {
		const points = Array.from({ length: MAX_LINE_POINTS + 1 }, (_, i): LonLat => [
			26 + i / 1000,
			58
		]);
		const { map } = drawing(...points);
		expect(map.linePoints).toHaveLength(MAX_LINE_POINTS);
		expect(map.linePoints.at(-1)).toEqual(points[MAX_LINE_POINTS - 1]);
		expect(map.finishLine()).toBe(true);
		expect(map.measurements[0].points).toHaveLength(MAX_LINE_POINTS);
	});

	it('shares the limit of 5 lines with the straight line tool', () => {
		const { map } = withParcel();
		map.chooseLineTool('measure');
		for (let i = 0; i < 3; i++) {
			map.addLinePoint(P1);
			map.addLinePoint(P2);
		}
		map.chooseLineTool('path');
		for (let i = 0; i < 2; i++) {
			map.addLinePoint(P1);
			map.addLinePoint(P2);
			map.addLinePoint(P3);
			map.finishLine();
		}
		expect(map.measurements.map((l) => l.points.length)).toEqual([2, 2, 2, 3, 3]);
		expect(map.canStartMeasurement).toBe(false);

		map.addLinePoint(P4);
		expect(map.linePoints).toEqual([]);
		map.chooseLineTool('measure');
		map.addLinePoint(P4);
		expect(map.linePoints).toEqual([]);
		expect(map.measurements).toHaveLength(5);
	});

	it('drops the line being drawn on a tool switch, between the line tools too', () => {
		const { map } = drawing(P1, P2);
		map.chooseLineTool('path'); // the same tool: kept
		expect(map.linePoints).toEqual([P1, P2]);
		map.chooseLineTool('measure');
		expect(map.linePoints).toEqual([]);

		map.addLinePoint(P1);
		map.chooseLineTool('path');
		expect(map.linePoints).toEqual([]);

		map.addLinePoint(P1);
		map.setTool('area');
		expect(map.linePoints).toEqual([]);
		map.setTool('path');
		map.addLinePoint(P1);
		map.setTool('select');
		expect(map.linePoints).toEqual([]);
	});

	it('keeps the line tool through a new conversation and a scope switch', () => {
		const { map } = drawing(P1);
		map.apply(event('parcel', B));
		expect(map.scope).toBe(`ky:${B}`);
		expect(map.linePoints).toEqual([]);
		expect(map.lineTool).toBe('path');
		map.clear();
		expect(map.tool).toBe('select');
		expect(map.lineTool).toBe('path');
	});

	it('"GPS-rada" sets the tool, GPS and track mode, keeping the line being drawn', () => {
		const { map } = drawing(P1, P2);
		expect(map.startTrackMode()).toBe(true);
		expect([map.tool, map.lineTool]).toEqual(['path', 'path']);
		expect([map.gpsMode, map.gpsTrack]).toEqual([true, true]);
		expect(map.recording).toBe(false);
		expect(map.linePoints).toEqual([P1, P2]);

		// "Murdjoon" goes back to points; GPS stays, and so does the line.
		map.chooseLineTool('path');
		expect([map.gpsMode, map.gpsTrack]).toEqual([true, false]);
		expect(map.linePoints).toEqual([P1, P2]);

		const other = withParcel().map;
		other.setTool('area');
		other.startTrackMode();
		expect([other.tool, other.lineTool]).toEqual(['path', 'path']);
	});

	it('"GPS-rada" and "Murdjoon" change nothing while a track records or is paused', () => {
		const { map } = drawing();
		map.startTrackMode();
		map.startTrack(P1);
		map.addTrackFix(P2);
		for (const paused of [false, true]) {
			if (paused) map.pauseTrack();
			expect(map.startTrackMode()).toBe(false);
			map.chooseLineTool('path');
			expect(map.gpsTrack).toBe(true);
			expect(map.recording).toBe(true);
			expect(map.paused).toBe(paused);
			expect(map.track).toHaveLength(2);
			expect(map.toolSwitch).toBeNull();
		}
	});

	it('the straight line tool finishes on its second point, as before', () => {
		const { map } = withParcel();
		map.chooseLineTool('measure');
		map.addLinePoint(P1);
		expect(map.canFinishLine).toBe(false);
		expect(map.finishLine()).toBe(false);
		map.addLinePoint(P3);
		expect(map.measurements.map((l) => l.points)).toEqual([[P1, P3]]);
	});

	it('re-measures a finished line when a middle point is dragged, and saves it', () => {
		const { map, changes } = drawing(P1, P2, P3, P4);
		map.finishLine();
		const [line] = map.measurements;
		map.startDrag({ kind: 'line', id: line.id, index: 2 });
		map.dragTo([26.02, 58.02]);
		expect(map.sketch.measurements[0].segments[1]).toBeGreaterThan(line.segments[1]);
		expect(map.endDrag()).toBe(true);
		expect(map.measurements[0]).toEqual(makeLine(line.id, [P1, P2, [26.02, 58.02], P4]));
		expect(changes).toEqual([1, 1]);
	});

	it('moves a point of the line being drawn without saving', () => {
		const { map, changes } = drawing(P1, P2, P3);
		map.startDrag({ kind: 'lineDrawing', index: 1 });
		map.dragTo(P4);
		expect(map.endDrag()).toBe(true);
		expect(map.linePoints).toEqual([P1, P4, P3]);
		expect(changes).toEqual([]);
	});
});

describe('MapState GPS track (spec 15)', () => {
	/** Metres per degree of latitude on the sphere `ol/sphere` uses. */
	const M_PER_DEG = (6371008.8 * Math.PI) / 180;

	/** A point `m` metres north of [26, 58] (and `east` degrees east). */
	const north = (m: number, east = 0): LonLat => [26 + east, 58 + m / M_PER_DEG];

	/** A map with unit A in the multi-point line tool, a clock the test moves, saves counted. */
	function tracking() {
		const changes: number[] = [];
		let time = 1_000_000;
		const map = new MapState(
			fakeFetchStands().fetchStands,
			undefined,
			quiet,
			() => changes.push(1),
			() => new Date(time)
		);
		map.apply(event('parcel'));
		map.chooseLineTool('path');
		const tick = (ms = 1000) => (time += ms);
		return { map, changes, tick };
	}

	it('records only once started, and adds fixes spaced 5 m apart', () => {
		const { map, tick } = tracking();
		expect(map.recording).toBe(false);
		expect(map.addTrackFix(north(10))).toBe(false);
		expect(map.track).toEqual([]);

		expect(map.startTrack(north(0))).toBe(true);
		expect(map.recording).toBe(true);
		expect(map.paused).toBe(false);
		tick();
		expect(map.addTrackFix(north(4))).toBe(false);
		tick();
		expect(map.addTrackFix(north(5))).toBe(true);
		tick();
		expect(map.addTrackFix(north(12))).toBe(true);
		expect(map.track.map((p) => p.point)).toEqual([north(0), north(5), north(12)]);
		expect(map.track.every((p) => !p.pinned)).toBe(true);
		// The panel draws it as the line being drawn, and its total is the raw track's.
		expect(map.linePoints).toEqual([north(0), north(5), north(12)]);
		expect(map.sketch.linePoints).toHaveLength(3);
		expect(map.startTrack(north(20))).toBe(false); // already recording
	});

	it('starts only in the multi-point line tool', () => {
		const { map } = tracking();
		map.setTool('measure');
		expect(map.canStartTrack).toBe(false);
		expect(map.startTrack(north(0))).toBe(false);
		map.setTool('area');
		expect(map.startTrack(north(0))).toBe(false);
		expect(map.recording).toBe(false);
	});

	it('continues the line being drawn, its points pinned', () => {
		const { map } = tracking();
		map.addLinePoint(north(0, 0.01));
		map.addLinePoint(north(0, 0.005));
		expect(map.startTrack(north(0))).toBe(true);
		expect(map.track).toEqual([
			{ point: north(0, 0.01), pinned: true, time: 0 },
			{ point: north(0, 0.005), pinned: true, time: 0 },
			expect.objectContaining({ point: north(0), pinned: false })
		]);
	});

	it('ignores automatic fixes while paused, and goes on after resuming', () => {
		const { map } = tracking();
		map.startTrack(north(0));
		map.pauseTrack();
		expect(map.paused).toBe(true);
		expect(map.recording).toBe(true); // still locked to the map
		expect(map.addTrackFix(north(10))).toBe(false);
		expect(map.addTrackFix(north(50))).toBe(false);
		map.resumeTrack();
		expect(map.paused).toBe(false);
		expect(map.addTrackFix(north(60))).toBe(true);
		// The paused part is one straight segment.
		expect(map.linePoints).toEqual([north(0), north(60)]);
	});

	it('pins a manual point, also while paused, and spaces the next fix from it', () => {
		const { map } = tracking();
		map.startTrack(north(0));
		map.pauseTrack();
		expect(map.addTrackFix(north(2), { manual: true })).toBe(true);
		map.resumeTrack();
		expect(map.addTrackFix(north(6))).toBe(false); // 4 m from the manual point
		expect(map.addTrackFix(north(7))).toBe(true);
		expect(map.track.map((p) => p.pinned)).toEqual([false, true, false]);
	});

	it('takes a map click while recording as a pinned point', () => {
		const { map } = tracking();
		map.startTrack(north(0));
		map.addLinePoint(north(1));
		expect(map.track.at(-1)).toEqual(expect.objectContaining({ point: north(1), pinned: true }));
	});

	it('refuses more than MAX_LINE_POINTS kept points', () => {
		const { map } = tracking();
		map.startTrack(north(0));
		// The first point, the pinned ones and an automatic end: 98 pinned fit.
		for (let i = 1; i <= MAX_LINE_POINTS - 2; i++) {
			expect(map.addTrackFix(north(i * 10), { manual: true })).toBe(true);
		}
		expect(map.canPinTrackPoint).toBe(false);
		expect(map.addTrackFix(north(10_000), { manual: true })).toBe(false);
		map.addLinePoint(north(10_000)); // a map click neither
		expect(map.track).toHaveLength(MAX_LINE_POINTS - 1);
		expect(map.addTrackFix(north(2000))).toBe(true); // walking on still works
		expect(map.finishLine()).toBe(true);
		expect(map.measurements[0].points).toHaveLength(MAX_LINE_POINTS);
	});

	it('does not continue a line that leaves no room for the track', () => {
		const { map } = tracking();
		for (let i = 0; i < MAX_LINE_POINTS; i++) map.addLinePoint(north(i * 10));
		expect(map.linePoints).toHaveLength(MAX_LINE_POINTS);
		expect(map.canStartTrack).toBe(false);
		map.undoLinePoint();
		expect(map.canStartTrack).toBe(true);
	});

	it('stops adding automatic fixes at MAX_TRACK_POINTS', () => {
		const { map } = tracking();
		map.startTrack(north(0));
		for (let i = 1; i < MAX_TRACK_POINTS; i++) map.addTrackFix(north(i * 5));
		expect(map.track).toHaveLength(MAX_TRACK_POINTS);
		expect(map.trackFull).toBe(true);
		expect(map.addTrackFix(north(MAX_TRACK_POINTS * 5))).toBe(false);
		expect(map.recording).toBe(true); // until finished or dropped
		expect(map.addTrackFix(north(MAX_TRACK_POINTS * 5), { manual: true })).toBe(true);
		expect(map.finishLine()).toBe(true);
		expect(map.measurements[0].points.length).toBeLessThanOrEqual(MAX_LINE_POINTS);
	});

	it('finishes a track simplified to MAX_LINE_POINTS, its pinned points kept, saved once', () => {
		const { map, changes, tick } = tracking();
		map.startTrack(north(0));
		// A 1 km zigzag, 6 m east and back every 5 m north: 200 points.
		for (let i = 1; i < 200; i++) {
			tick();
			map.addTrackFix(north(i * 5, i % 2 === 0 ? 0 : 0.0001));
		}
		map.addTrackFix(north(1003, 0.0002), { manual: true });
		map.addTrackFix(north(1010));
		const pinned = north(1003, 0.0002);
		expect(changes).toEqual([]);

		expect(map.finishLine()).toBe(true);
		const [line] = map.measurements;
		expect(line.points.length).toBeLessThanOrEqual(MAX_LINE_POINTS);
		expect(line.points[0]).toEqual(north(0));
		expect(line.points.at(-1)).toEqual(north(1010));
		expect(line.points).toContainEqual(pinned);
		expect(changes).toEqual([1]);
		expect(map.recording).toBe(false);
		expect(map.track).toEqual([]);
		expect(map.linePoints).toEqual([]);
	});

	it('finishes a short track unchanged', () => {
		const { map } = tracking();
		map.startTrack(north(0));
		expect(map.finishLine()).toBe(false); // one point: nothing to finish
		expect(map.recording).toBe(true);
		map.addTrackFix(north(10));
		expect(map.finishLine()).toBe(true);
		expect(map.measurements[0]).toEqual(makeLine(map.measurements[0].id, [north(0), north(10)]));
	});

	it('undoes the points of the last 10 s, or the last point', () => {
		const { map, tick } = tracking();
		map.startTrack(north(0));
		tick(20_000);
		map.addTrackFix(north(10));
		tick(5000);
		map.addTrackFix(north(20));
		tick(4000);
		map.addTrackFix(north(30));
		tick(2000); // north(10) is 11 s old, the other two 6 s and 2 s
		map.undoLinePoint();
		expect(map.linePoints).toEqual([north(0), north(10)]);
		expect(map.recording).toBe(true);

		tick(60_000); // none is new: the last one goes
		map.undoLinePoint();
		expect(map.linePoints).toEqual([north(0)]);
		map.undoLinePoint();
		map.undoLinePoint();
		expect(map.track).toEqual([]);
		expect(map.recording).toBe(true);
		expect(map.addTrackFix(north(40))).toBe(true); // the next fix starts it again
		expect(map.linePoints).toEqual([north(40)]);
	});

	it('drops the track on "Katkesta", a tool switch and a scope switch', () => {
		const { map, changes } = tracking();
		map.startTrack(north(0));
		map.addTrackFix(north(10));
		map.cancelLine();
		expect(map.recording).toBe(false);
		expect(map.track).toEqual([]);
		expect(map.linePoints).toEqual([]);

		map.startTrack(north(0));
		map.setTool('area');
		expect(map.recording).toBe(false);
		expect(map.track).toEqual([]);
		expect(map.linePoints).toEqual([]);

		map.chooseLineTool('path');
		map.startTrack(north(0));
		map.pauseTrack();
		map.apply(event('parcel', B));
		expect(map.recording).toBe(false);
		expect(map.paused).toBe(false);
		expect(map.track).toEqual([]);
		expect(map.linePoints).toEqual([]);
		expect(changes).toEqual([]);
	});

	it('keeps the points of a track from being dragged', () => {
		const { map } = tracking();
		map.startTrack(north(0));
		map.addTrackFix(north(10));
		map.startDrag({ kind: 'lineDrawing', index: 1 });
		expect(map.drag).toBeNull();
	});

	it('keeps gpsMode and gpsTrack through a scope switch and clear()', () => {
		const { map } = tracking();
		expect(map.gpsMode).toBe(false);
		expect(map.gpsTrack).toBe(false);
		map.gpsMode = true;
		map.gpsTrack = true;
		map.apply(event('parcel', B));
		map.clear();
		expect(map.gpsMode).toBe(true);
		expect(map.gpsTrack).toBe(true);
	});
});

describe('MapState border question (spec 15 §7.6)', () => {
	const START: LonLat = [26.7, 58.38];
	const M_PER_DEG = (6371008.8 * Math.PI) / 180;

	/** `START` moved `east` and `north` metres. */
	function at(east: number, north: number): LonLat {
		const cos = Math.cos((START[1] * Math.PI) / 180);
		return [START[0] + east / (M_PER_DEG * cos), START[1] + north / M_PER_DEG];
	}

	/** The outlines of a rectangle `east` × `north` metres from `START`. */
	function rectangle(owner: Parameters<typeof outlinesOf>[0], east: number, north: number) {
		const corners = [at(0, 0), at(east, 0), at(east, north), at(0, north), at(0, 0)];
		return outlinesOf(owner, {
			type: 'Polygon',
			coordinates: [corners.map((c) => fromLonLat(c))]
		});
	}

	// A 200 m unit, and a stand in its south-west corner sharing its west and south edges.
	const unit = rectangle({ kind: 'unit', cadastralId: A }, 200, 200);
	const stand = rectangle({ kind: 'stand', cadastralId: A, stand: '14' }, 50, 100);
	const outlines = [...unit, ...stand];

	/** 7 m from the unit's west edge (only the unit's: north of the stand). */
	const NEAR = at(7, 150);
	/** The place on the west edge nearest `NEAR`. */
	const ON_EDGE = at(0, 150);
	/** Far from every edge. */
	const FAR = at(120, 120);

	/** Within `metres` of `point`. */
	function close(a: LonLat, b: LonLat, metres = 0.01) {
		return distance(a, b) < metres;
	}

	/** A map in `tool` whose panel finds the outlines above. */
	function asking(tool: 'measure' | 'path' | 'area' = 'path', changes: number[] = []) {
		let time = 1_000_000;
		const map = new MapState(
			fakeFetchStands().fetchStands,
			undefined,
			quiet,
			() => changes.push(1),
			() => new Date(time++)
		);
		map.apply(event('parcel'));
		map.setBorderFinder((point) => borderCandidates(point, outlines));
		if (tool === 'area') map.setTool('area');
		else map.chooseLineTool(tool);
		return map;
	}

	const gps = { gps: true };

	it('asks about a GPS start within 15 m, not at 16 m', () => {
		const map = asking('measure');
		map.addLinePoint(at(14.9, 150), gps);
		const question = map.borderQuestion!;
		expect(question.at).toBe('start');
		expect(question.point).toEqual(at(14.9, 150));
		expect(question.candidates.map((c) => c.name)).toEqual([`katastriüksus ${A}`]);
		expect(question.chosen).toBe(question.candidates[0]);
		expect(map.linePoints).toEqual([at(14.9, 150)]); // measuring goes on

		const far = asking('measure');
		far.addLinePoint(at(16, 150), gps);
		expect(far.borderQuestion).toBeNull();
	});

	it('asks for the first point of every tool and a new track', () => {
		const area = asking('area');
		area.addAreaPoint(NEAR, [], [], gps);
		expect(area.borderQuestion?.at).toBe('start');

		const track = asking('path');
		track.startTrack(NEAR);
		expect(track.borderQuestion?.at).toBe('start');
		expect(track.recording).toBe(true); // recording goes on
	});

	it('never asks for a click, with snapping off, or without the panel', () => {
		const click = asking('measure');
		click.addLinePoint(NEAR);
		expect(click.borderQuestion).toBeNull();

		const off = asking('measure');
		off.snapping = false;
		off.addLinePoint(NEAR, gps);
		expect(off.borderQuestion).toBeNull();

		const closed = asking('measure');
		closed.setBorderFinder(null);
		closed.addLinePoint(NEAR, gps);
		expect(closed.borderQuestion).toBeNull();
	});

	it('never asks about a middle point', () => {
		const map = asking('path');
		map.addLinePoint(FAR, gps);
		map.addLinePoint(NEAR, gps);
		map.addLinePoint(at(5, 50), gps);
		expect(map.borderQuestion).toBeNull();
		expect(map.linePoints).toEqual([FAR, NEAR, at(5, 50)]);
	});

	it('"Pane piirile" moves the start onto the chosen outline, "Jäta siia" keeps it', () => {
		const map = asking('path');
		map.addLinePoint(NEAR, gps);
		map.addLinePoint(FAR, gps);
		expect(map.answerBorder(true)).toBe(true);
		expect(map.borderQuestion).toBeNull();
		expect(close(map.linePoints[0], ON_EDGE)).toBe(true);
		expect(map.linePoints[1]).toEqual(FAR);

		const kept = asking('path');
		kept.addLinePoint(NEAR, gps);
		kept.answerBorder(false);
		expect(kept.linePoints).toEqual([NEAR]);
	});

	it('puts the point on a corner when one is near', () => {
		const map = asking('measure');
		map.addLinePoint(at(-3, 197), gps); // 3 m from the unit's north-west corner
		map.answerBorder(true);
		expect(close(map.linePoints[0], at(0, 200))).toBe(true);
	});

	it('lists the outlines nearest first and moves onto the one chosen', () => {
		const map = asking('measure');
		map.addLinePoint(at(9, 98), gps); // 2 m from stand 14's north edge, 9 m from the west edge
		const question = map.borderQuestion!;
		expect(question.candidates.map((c) => c.name)).toEqual(['eraldis 14', `katastriüksus ${A}`]);
		map.chooseBorder(question.candidates[1].key);
		expect(map.borderQuestion!.chosen.name).toBe(`katastriüksus ${A}`);
		map.chooseBorder('nothing');
		expect(map.borderQuestion!.chosen.name).toBe(`katastriüksus ${A}`);
		map.answerBorder(true);
		expect(close(map.linePoints[0], at(0, 98))).toBe(true);
	});

	it('counts an open start question as "Jäta siia" when the line is finished', () => {
		const changes: number[] = [];
		const map = asking('measure', changes);
		map.addLinePoint(NEAR, gps);
		map.addLinePoint(FAR); // a click: never asked about
		expect(map.borderQuestion).toBeNull();
		expect(map.measurements[0].points).toEqual([NEAR, FAR]);
		expect(changes).toEqual([1]);
	});

	it('waits for the end question of a straight line', () => {
		const changes: number[] = [];
		const map = asking('measure', changes);
		map.addLinePoint(FAR, gps);
		map.addLinePoint(NEAR, gps);
		expect(map.borderQuestion?.at).toBe('end');
		expect(map.measurements).toEqual([]);
		expect(map.linePoints).toEqual([FAR]);
		map.addLinePoint(at(100, 100)); // nothing while it is open
		expect(map.linePoints).toEqual([FAR]);

		expect(map.answerBorder(true)).toBe(true);
		expect(map.measurements).toHaveLength(1);
		expect(map.measurements[0].points[0]).toEqual(FAR);
		expect(close(map.measurements[0].points[1], ON_EDGE)).toBe(true);
		expect(changes).toEqual([1]);
	});

	it('blocks finishing a multi-point line until the end question is answered', () => {
		const changes: number[] = [];
		const map = asking('path', changes);
		map.addLinePoint(FAR, gps);
		map.addLinePoint(at(100, 150), gps);
		map.addLinePoint(NEAR, gps);
		expect(map.borderQuestion).toBeNull(); // a middle point, until it is the end
		expect(map.finishLine()).toBe(false);
		expect(map.borderQuestion?.at).toBe('end');
		expect(map.finishLine()).toBe(false); // Enter again: still waiting
		expect(map.measurements).toEqual([]);

		map.closeBorderQuestion(); // "Tagasi": nothing finished
		expect(map.borderQuestion).toBeNull();
		expect(map.linePoints).toEqual([FAR, at(100, 150), NEAR]);
		expect(changes).toEqual([]);

		map.finishLine();
		map.answerBorder(false); // "Jäta siia"
		expect(map.measurements[0].points).toEqual([FAR, at(100, 150), NEAR]);
		expect(changes).toEqual([1]);
	});

	it('closes the end question on undo, without dropping a point', () => {
		const map = asking('path');
		map.addLinePoint(FAR, gps);
		map.addLinePoint(NEAR, gps);
		map.finishLine();
		map.undoLinePoint();
		expect(map.borderQuestion).toBeNull();
		expect(map.linePoints).toEqual([FAR, NEAR]);
	});

	it('does not ask at the end when the last point is a click or was dragged', () => {
		const clicked = asking('path');
		clicked.addLinePoint(FAR, gps);
		clicked.addLinePoint(NEAR);
		expect(clicked.finishLine()).toBe(true);

		const dragged = asking('path');
		dragged.addLinePoint(FAR, gps);
		dragged.addLinePoint(at(100, 100), gps);
		dragged.startDrag({ kind: 'lineDrawing', index: 1 });
		dragged.dragTo(NEAR);
		dragged.endDrag();
		expect(dragged.finishLine()).toBe(true);
	});

	it('drops the question with the line or the tool', () => {
		const undone = asking('path');
		undone.addLinePoint(NEAR, gps);
		undone.undoLinePoint();
		expect(undone.borderQuestion).toBeNull();

		const cancelled = asking('path');
		cancelled.addLinePoint(NEAR, gps);
		cancelled.cancelLine();
		expect(cancelled.borderQuestion).toBeNull();

		const switched = asking('path');
		switched.addLinePoint(NEAR, gps);
		switched.setTool('area');
		expect(switched.borderQuestion).toBeNull();

		const scope = asking('path');
		scope.addLinePoint(NEAR, gps);
		scope.apply(event('parcel', B));
		expect(scope.borderQuestion).toBeNull();
	});

	it('asks at both ends of a track, and waits at the end', () => {
		const changes: number[] = [];
		const map = asking('path', changes);
		map.startTrack(NEAR);
		map.answerBorder(true);
		expect(close(map.track[0].point, ON_EDGE)).toBe(true);
		map.addTrackFix(at(60, 150));
		map.addTrackFix(at(60, 190)); // 10 m from the north edge

		expect(map.finishLine()).toBe(false);
		expect(map.borderQuestion?.at).toBe('end');
		expect(map.addTrackFix(at(60, 170))).toBe(false); // standing at the end
		expect(map.recording).toBe(true);

		map.answerBorder(true);
		expect(map.recording).toBe(false);
		const { points } = map.measurements[0];
		expect(close(points[0], ON_EDGE)).toBe(true);
		expect(close(points.at(-1)!, at(60, 200))).toBe(true);
		expect(changes).toEqual([1]);
	});

	it("asks at the end of an area that would end on its first corner's outline", () => {
		const map = asking('area');
		map.addAreaPoint(at(4, 50), [], [], gps); // 4 m from the shared west edge
		expect(map.answerBorder(true)).toBe(true);
		expect(close(map.areaPoints[0], at(0, 50))).toBe(true);
		expect(map.areaStartOn.map((p) => p.key).sort()).toEqual([unit[0].key, stand[0].key].sort());
		map.addAreaPoint(at(30, 60), [], [], gps);
		map.addAreaPoint(at(30, 80), [], [], gps);
		expect(map.borderQuestion).toBeNull(); // middle corners

		expect(map.addAreaPoint(at(4, 90), [], [], gps)).toBe(true);
		expect(map.borderQuestion?.at).toBe('end');
		expect(map.areaPoints).toHaveLength(3); // waiting
		expect(map.addAreaPoint(at(20, 20))).toBe('choosing');

		expect(map.answerBorder(true)).toBe(true);
		expect(map.areaChoice).not.toBeNull(); // the side choice follows
		expect(close(map.areaChoice!.points.at(-1)!, at(0, 90))).toBe(true);
	});

	it('takes an area\'s end question answered "Jäta siia" as a corner', () => {
		const map = asking('area');
		map.addAreaPoint(at(4, 50), [], [], gps);
		map.answerBorder(true);
		map.addAreaPoint(at(30, 60), [], [], gps);
		map.addAreaPoint(at(4, 90), [], [], gps);
		expect(map.answerBorder(false)).toBe(true);
		expect(map.areaChoice).toBeNull();
		expect(map.areaPoints).toEqual([map.areaPoints[0], at(30, 60), at(4, 90)]);
	});

	it('does not ask at an area corner when the first corner is not on an outline', () => {
		const map = asking('area');
		map.addAreaPoint(at(4, 50), [], [], gps);
		map.answerBorder(false); // the first corner stays off the outline
		map.addAreaPoint(at(30, 60), [], [], gps);
		map.addAreaPoint(at(4, 90), [], [], gps);
		expect(map.borderQuestion).toBeNull();
		expect(map.areaPoints).toHaveLength(3);
	});

	it('a tool switch\'s "Lõpeta rada" waits for the end question, then switches', () => {
		const map = asking('path');
		map.startTrack(FAR);
		map.addTrackFix(at(120, 150));
		map.addTrackFix(at(120, 190)); // 10 m from the north edge
		map.chooseTool('area');
		map.finishTrackAndSwitch();
		expect(map.borderQuestion?.at).toBe('end');
		expect(map.toolSwitch).toBeNull();
		expect(map.tool).toBe('path');

		map.closeBorderQuestion(); // "Tagasi": the track and the tool stay
		expect(map.recording).toBe(true);
		map.finishLine();
		map.answerBorder(false);
		expect(map.recording).toBe(false);
		expect(map.tool).toBe('path'); // finished without the switch: no switch

		const switching = asking('path');
		switching.startTrack(FAR);
		switching.addTrackFix(at(120, 190));
		switching.chooseTool('area');
		switching.finishTrackAndSwitch();
		switching.answerBorder(true);
		expect(switching.measurements).toHaveLength(1);
		expect(switching.tool).toBe('area');
	});
});

describe('MapState locked while a track records (spec 15 §7.4)', () => {
	const M_PER_DEG = (6371008.8 * Math.PI) / 180;
	const north = (m: number): LonLat => [26, 58 + m / M_PER_DEG];

	/** A map in the multi-point line tool recording a track of two points, the panel open. */
	function recording() {
		const map = new MapState(fakeFetchStands().fetchStands, undefined, quiet);
		map.apply(event('parcel'));
		map.show();
		map.chooseLineTool('path');
		map.startTrack(north(0));
		map.addTrackFix(north(10));
		return map;
	}

	it("can't close the panel while recording or paused; can after finishing or dropping", () => {
		const map = recording();
		map.close();
		expect(map.open).toBe(true);
		map.pauseTrack();
		map.close();
		expect(map.open).toBe(true);
		map.finishLine();
		map.close();
		expect(map.open).toBe(false);

		const dropped = recording();
		dropped.cancelLine();
		dropped.close();
		expect(dropped.open).toBe(false);
	});

	it('another tool asks first and keeps the track; the same tool changes nothing', () => {
		const map = recording();
		expect(map.chooseTool('path')).toBe(true);
		expect(map.toolSwitch).toBeNull();

		expect(map.chooseTool('area')).toBe(false);
		expect(map.toolSwitch).toBe('area');
		expect(map.tool).toBe('path');
		expect(map.recording).toBe(true);
		expect(map.track).toHaveLength(2);

		map.keepTrack(); // "Tagasi"
		expect(map.toolSwitch).toBeNull();
		expect(map.recording).toBe(true);

		expect(map.chooseLineTool('measure')).toBe(false);
		expect(map.toolSwitch).toBe('measure');
		expect(map.lineTool).toBe('path');
	});

	it('GPS mode stays on while recording and paused (spec 16 §5.9)', () => {
		const map = recording();
		expect(map.setGpsMode(true)).toBe(true);
		expect(map.setGpsMode(false)).toBe(false);
		expect(map.gpsMode).toBe(true);
		map.pauseTrack();
		expect(map.setGpsMode(false)).toBe(false);
		expect(map.gpsMode).toBe(true);
		map.finishLine();
		expect(map.setGpsMode(false)).toBe(true);
		expect(map.gpsMode).toBe(false);
	});

	it('"Lõpeta rada" finishes the track, then switches', () => {
		const map = recording();
		map.chooseLineTool('measure');
		map.finishTrackAndSwitch();
		expect(map.recording).toBe(false);
		expect(map.measurements[0].points).toEqual([north(0), north(10)]);
		expect(map.tool).toBe('measure');
		expect(map.lineTool).toBe('measure');
		expect(map.toolSwitch).toBeNull();
	});

	it('"Katkesta rada" drops the track, then switches', () => {
		const map = recording();
		map.chooseTool('select');
		map.cancelTrackAndSwitch();
		expect(map.recording).toBe(false);
		expect(map.measurements).toEqual([]);
		expect(map.tool).toBe('select');
	});

	it('the question goes when the track is finished another way', () => {
		const map = recording();
		map.chooseTool('area');
		map.finishLine(); // the box's own "Lõpeta"
		expect(map.toolSwitch).toBeNull();
		expect(map.tool).toBe('path');
	});
});

describe('MapState area tool', () => {
	// A square of about 589 m × 1112 m, corners counter-clockwise.
	const SW: [number, number] = [26, 58];
	const SE: [number, number] = [26.01, 58];
	const NE: [number, number] = [26.01, 58.01];
	const NW: [number, number] = [26, 58.01];

	/** `count` finished squares. */
	function drawn(map: MapState, count: number) {
		for (let i = 0; i < count; i++) {
			for (const p of [SW, SE, NE, NW]) map.addAreaPoint(p);
			map.closeArea();
		}
	}

	it('adds points until the first one closes the area', () => {
		const { map } = withParcel();
		map.setTool('area');
		expect(map.addAreaPoint(SW)).toBe(true);
		expect(map.addAreaPoint(SE)).toBe(true);
		expect(map.canCloseArea).toBe(false);
		expect(map.closeArea()).toBe(false);
		map.addAreaPoint(NE);
		map.addAreaPoint(NW);
		expect(map.areaPoints).toEqual([SW, SE, NE, NW]);

		expect(map.closeArea()).toBe(true);
		expect(map.areaPoints).toEqual([]);
		expect(map.areas).toHaveLength(1);
		const [area] = map.areas;
		expect(area.points).toEqual([SW, SE, NE, NW]);
		expect(area.sides.map(Math.round)).toEqual([589, 1112, 589, 1112]);
		expect(area.squareMeters / (589 * 1112)).toBeCloseTo(1, 2);
	});

	it('closes with three points', () => {
		const { map } = withParcel();
		for (const p of [SW, SE, NE]) map.addAreaPoint(p);
		expect(map.closeArea()).toBe(true);
		expect(map.areas[0].sides).toHaveLength(3);
	});

	it('refuses a point whose side would cross another', () => {
		const { map } = withParcel();
		for (const p of [SW, NE, SE]) map.addAreaPoint(p);
		// SE -> NW crosses SW -> NE.
		expect(map.addAreaPoint(NW)).toBe('sides');
		expect(map.areaPoints).toEqual([SW, NE, SE]);
	});

	it('refuses to close when the closing side would cross another', () => {
		const { map } = withParcel();
		for (const p of [SW, SE, NW, NE]) map.addAreaPoint(p);
		// NE -> SW crosses SE -> NW.
		expect(map.closeArea()).toBe(false);
		expect(map.areaPoints).toHaveLength(4);
		expect(map.areas).toEqual([]);
	});

	it('holds at most three areas and starts none while full', () => {
		const { map } = withParcel();
		drawn(map, 3);
		expect(map.canStartArea).toBe(false);
		expect(map.addAreaPoint(SW)).toBe('full');
		expect(map.areaPoints).toEqual([]);

		map.removeArea(map.areas[1].id);
		expect(map.areas).toHaveLength(2);
		expect(map.addAreaPoint(SW)).toBe(true);
	});

	it('finishes the area being drawn as the third', () => {
		const { map } = withParcel();
		drawn(map, 2);
		for (const p of [SW, SE, NE]) map.addAreaPoint(p);
		expect(map.closeArea()).toBe(true);
		expect(map.areas).toHaveLength(3);
		expect(new Set(map.areas.map((area) => area.id)).size).toBe(3);
	});

	it('undoes the last point and cancels the area being drawn', () => {
		const { map } = withParcel();
		for (const p of [SW, SE, NE]) map.addAreaPoint(p);
		map.undoAreaPoint();
		expect(map.areaPoints).toEqual([SW, SE]);
		map.cancelArea();
		expect(map.areaPoints).toEqual([]);
		map.undoAreaPoint();
		expect(map.areaPoints).toEqual([]);
	});

	it("keeps the first point's outline positions, and forgets them with that point", () => {
		const { map } = withParcel();
		map.setTool('area');
		const on = [{ key: 'unit:A#0.0', edge: 1, fraction: 0.5 }];
		map.addAreaPoint(SW, on);
		map.addAreaPoint(SE, [{ key: 'unit:A#0.0', edge: 2, fraction: 0 }]);
		expect(map.areaStartOn).toEqual(on); // only the first point's
		map.undoAreaPoint();
		expect(map.areaStartOn).toEqual(on);
		map.undoAreaPoint();
		expect(map.areaStartOn).toEqual([]);

		map.addAreaPoint(SW, on);
		map.cancelArea();
		expect(map.areaStartOn).toEqual([]);

		map.addAreaPoint(SW, on);
		map.addAreaPoint(SE);
		map.addAreaPoint(NE);
		map.closeArea();
		expect(map.areaStartOn).toEqual([]);

		map.addAreaPoint(SW, on);
		map.setTool('measure');
		expect(map.areaStartOn).toEqual([]);

		map.setTool('area');
		map.addAreaPoint(SW, on);
		map.apply(event('stands'));
		expect(map.areaStartOn).toEqual(on); // the same scope
		map.apply(event('parcel', B));
		expect(map.areaStartOn).toEqual([]);
	});

	it("takes the first point's new positions when it is dragged", () => {
		const { map } = withParcel();
		map.setTool('area');
		map.addAreaPoint(SW, [{ key: 'unit:A#0.0', edge: 0, fraction: 0 }]);
		map.addAreaPoint(SE);
		const on = [{ key: 'property#0.0', edge: 3, fraction: 0.25 }];
		map.startDrag({ kind: 'drawing', index: 0 });
		map.dragTo(NW, on);
		map.endDrag();
		expect(map.areaPoints).toEqual([NW, SE]);
		expect(map.areaStartOn).toEqual(on);

		// Another point moved: the first one's positions stay.
		map.startDrag({ kind: 'drawing', index: 1 });
		map.dragTo(NE, []);
		map.endDrag();
		expect(map.areaStartOn).toEqual(on);

		// Dropped off every outline.
		map.startDrag({ kind: 'drawing', index: 0 });
		map.dragTo(SW);
		map.endDrag();
		expect(map.areaStartOn).toEqual([]);
	});

	it('keeps finished areas in other tools, but not the area being drawn', () => {
		const { map } = withParcel();
		map.setTool('area');
		drawn(map, 1);
		map.addAreaPoint(SW);
		map.setTool('measure');
		expect(map.areas).toHaveLength(1);
		expect(map.areaPoints).toEqual([]);
	});

	it('"Eemalda kõik" removes the lines and the areas', () => {
		const { map } = withParcel();
		map.addLinePoint(SW);
		map.addLinePoint(NE);
		drawn(map, 2);
		map.addAreaPoint(SW);
		map.clearMeasurements();
		expect(map.measurements).toEqual([]);
		expect(map.areas).toEqual([]);
		expect(map.areaPoints).toEqual([]);
	});

	it('keeps the areas for events of the same scope, drops them when the scope switches', () => {
		const { map } = withParcel();
		drawn(map, 1);
		map.addAreaPoint(SW);

		map.apply(event('stands'));
		expect(map.areas).toHaveLength(1);
		expect(map.areaPoints).toEqual([SW]);

		map.apply(event('parcel', B));
		expect(map.areas).toEqual([]);
		expect(map.areaPoints).toEqual([]);
	});

	it('shows a dragged corner live and keeps it where it is dropped', () => {
		const { map } = withParcel();
		drawn(map, 1);
		const [square] = map.areas;
		const handle = { kind: 'area', id: square.id, index: 2 } as const;
		const corner: [number, number] = [26.02, 58.02];

		map.startDrag(handle);
		expect(map.sketch.areas).toBe(map.areas); // not moved yet
		map.dragTo(corner);
		expect(map.sketch.areas[0].points[2]).toEqual(corner);
		expect(map.sketch.areas[0].squareMeters).toBeGreaterThan(square.squareMeters);
		expect(map.areas[0]).toBe(square); // nothing changes until the drop
		expect(map.dragBlocked).toBe(false);

		expect(map.endDrag()).toBe(true);
		expect(map.drag).toBeNull();
		expect(map.areas[0].points[2]).toEqual(corner);
		expect(map.areas[0].id).toBe(square.id);
		expect(map.sketch.areas).toBe(map.areas);
	});

	it('puts a dropped corner back when the sides would cross', () => {
		const { map } = withParcel();
		drawn(map, 1);
		const [square] = map.areas;
		map.startDrag({ kind: 'area', id: square.id, index: 0 });
		map.dragTo([26.005, 58.02]); // above the north side
		expect(map.dragBlocked).toBe(true);
		expect(map.sketch.areas[0].points[0]).toEqual([26.005, 58.02]);

		expect(map.endDrag()).toBe(false);
		expect(map.areas).toEqual([square]);
		expect(map.dragBlocked).toBe(false);
	});

	it('Escape while dragging puts the point back', () => {
		const { map } = withParcel();
		drawn(map, 1);
		const [square] = map.areas;
		map.startDrag({ kind: 'area', id: square.id, index: 2 });
		map.dragTo([26.02, 58.02]);
		map.cancelDrag();
		expect(map.drag).toBeNull();
		expect(map.endDrag()).toBe(true); // the mouse button comes up later: nothing to do
		expect(map.areas).toEqual([square]);
	});

	it('moves the points of lines and of the area being drawn', () => {
		const { map } = withParcel();
		map.addLinePoint(SW);
		map.addLinePoint(SE);
		const [line] = map.measurements;
		map.startDrag({ kind: 'line', id: line.id, index: 1 });
		map.dragTo(NE);
		expect(map.sketch.measurements[0].meters).toBeCloseTo(distance(SW, NE), 6);
		map.endDrag();
		expect(map.measurements[0].points).toEqual([SW, NE]);

		map.setTool('area');
		for (const p of [SW, SE, NE]) map.addAreaPoint(p);
		map.startDrag({ kind: 'drawing', index: 1 });
		map.dragTo(NW);
		map.endDrag();
		expect(map.areaPoints).toEqual([SW, NW, NE]);
	});

	it('a click without a move changes nothing', () => {
		const { map } = withParcel();
		drawn(map, 1);
		const before = map.areas;
		map.startDrag({ kind: 'area', id: before[0].id, index: 0 });
		expect(map.endDrag()).toBe(true);
		expect(map.areas).toBe(before);
	});

	it('drops a drag when the measurements are cleared', () => {
		const { map } = withParcel();
		drawn(map, 1);
		map.startDrag({ kind: 'area', id: map.areas[0].id, index: 0 });
		map.dragTo(NE);
		map.apply(event('parcel', B));
		expect(map.drag).toBeNull();
		expect(map.endDrag()).toBe(true);
		expect(map.areas).toEqual([]);
	});

	it('a new conversation drops the areas', () => {
		const { map } = withParcel();
		map.setTool('area');
		drawn(map, 1);
		map.clear();
		expect(map.areas).toEqual([]);
		expect(map.tool).toBe('select');
	});
});

describe('MapState closing an area along an outline', () => {
	// A stand, and the unit around it sharing its south, west and north edges.
	const stand = outlinesOf(
		{ kind: 'stand', cadastralId: A, stand: '1' },
		view(26, 58, 26.01, 58.01)
	);
	const unit = outlinesOf({ kind: 'unit', cadastralId: A }, view(26, 58, 26.02, 58.01));
	const both = [...unit, ...stand];
	// On the stand's (and the unit's) south and north edges, and two corners inside the stand.
	const S: [number, number] = [26.005, 58];
	const N: [number, number] = [26.005, 58.01];
	const M: [number, number] = [26.004, 58.005];
	const P: [number, number] = [26.002, 58.003];
	/** Right of the stand, inside the unit. */
	const X: [number, number] = [26.015, 58.005];

	/** A Polygon of the rectangle west, south, east, north, in view coordinates. */
	function view(w: number, s: number, e: number, n: number) {
		const corners = [
			[w, s],
			[e, s],
			[e, n],
			[w, n],
			[w, s]
		].map((corner) => fromLonLat(corner));
		return { type: 'Polygon', coordinates: [corners] };
	}

	/** The positions of `point` on `outlines`, as the panel's snap gives them. */
	function at(point: [number, number], outlines: Outline[]) {
		return snap(fromLonLat(point), outlines, 1)?.on ?? [];
	}

	/** A map in the area tool with a line from S to N ended on `outlines`. */
	function choosing(outlines: Outline[] = both, onMeasurementsChange?: () => void) {
		const { map } = withParcel(A, onMeasurementsChange);
		map.setTool('area');
		map.addAreaPoint(S, at(S, outlines));
		expect(map.addAreaPoint(N, at(N, outlines), outlines)).toBe(true);
		return map;
	}

	it('ends a two-point line on an outline the first point lies on, the smallest first', () => {
		const map = choosing();
		const choice = map.areaChoice!;
		expect(choice.points).toEqual([S, N]);
		expect(map.areaPoints).toEqual([S]); // the end is the choice's
		expect(choice.options.map((option) => option.name)).toEqual([
			'eraldis 1',
			`katastriüksus ${A}`
		]);
		expect(choice.chosen).toBe(choice.options[0]);
		const [first, second] = choice.chosen.sides;
		expect(first.valid && second.valid).toBe(true);
		expect(first.squareMeters / second.squareMeters).toBeCloseTo(1, 3); // halves
	});

	it('closes on the first point as before, even when it lies on the outline', () => {
		const { map } = withParcel();
		map.setTool('area');
		for (const p of [S, M, P]) map.addAreaPoint(p, at(p, both), both);
		expect(map.addAreaPoint(S, at(S, both), both)).toBe(true);
		expect(map.areaChoice).toBeNull();
		expect(map.areas).toHaveLength(1);
		expect(map.areas[0].border).toBeUndefined();
		expect(map.areas[0].points).toEqual([S, M, P]);
	});

	it('takes a point on an outline the first point is not on as a corner', () => {
		const { map } = withParcel();
		map.setTool('area');
		map.addAreaPoint(S, at(S, stand));
		const east: [number, number] = [26.02, 58.005]; // on the unit only
		expect(map.addAreaPoint(east, at(east, unit), unit)).toBe(true);
		expect(map.areaChoice).toBeNull();
		expect(map.areaPoints).toEqual([S, east]);

		// Without the rings, an end on a shared outline is a corner too.
		expect(map.addAreaPoint(N, at(N, stand))).toBe(true);
		expect(map.areaChoice).toBeNull();
		expect(map.areaPoints).toEqual([S, east, N]);
	});

	it('refuses a line that crosses the outline, and leaves out an outline it crosses', () => {
		const { map } = withParcel();
		map.setTool('area');
		map.addAreaPoint(S, at(S, both));
		map.addAreaPoint(X); // out through the stand's east edge
		expect(map.addAreaPoint(N, at(N, stand), stand)).toBe('border');
		expect(map.areaPoints).toEqual([S, X]);
		expect(map.areaChoice).toBeNull();

		// Inside the unit all the way: only the unit.
		expect(map.addAreaPoint(N, at(N, both), both)).toBe(true);
		expect(map.areaChoice!.options.map((option) => option.name)).toEqual([`katastriüksus ${A}`]);
	});

	it('switches the outline the sides are shown for', () => {
		const map = choosing();
		map.setChoiceOutline(unit[0].key);
		const choice = map.areaChoice!;
		expect(choice.chosen.key).toBe(unit[0].key);
		const [larger, smaller] = choice.chosen.sides;
		expect(larger.squareMeters / smaller.squareMeters).toBeCloseTo(3, 2);
		map.setChoiceOutline('stand:nowhere#0.0');
		expect(map.areaChoice).toBe(choice);
	});

	it('picks a side: one more area, closed along the outline, and the choice is gone', () => {
		const map = choosing();
		const side = map.areaChoice!.chosen.sides[1];
		expect(map.chooseSide(1)).toBe(true);
		expect(map.areaChoice).toBeNull();
		expect(map.areaPoints).toEqual([]);
		expect(map.areaStartOn).toEqual([]);
		expect(map.areas).toHaveLength(1);
		const [area] = map.areas;
		expect(area.points).toEqual(side.points);
		expect(area.squareMeters).toBeCloseTo(side.squareMeters, 6);
		expect(area.sides).toHaveLength(1); // only the drawn side
		expect(area.border).toMatchObject({ name: 'eraldis 1', direction: side.direction, drawn: 2 });
	});

	it('continues drawing freely with the end as the last corner', () => {
		const map = choosing();
		expect(map.canEndAlongOutline).toBe(true);
		map.continueDrawing();
		expect(map.areaChoice).toBeNull();
		expect(map.areaPoints).toEqual([S, N]);
		expect(map.canEndAlongOutline).toBe(false);

		// A click on the same outline is a corner now, not an end (nor a refused one).
		const W: [number, number] = [26, 58.005]; // the stand's and the unit's west edge
		expect(map.addAreaPoint(W, at(W, both), both)).toBe(true);
		expect(map.areaChoice).toBeNull();
		expect(map.areaPoints).toEqual([S, N, W]);

		// The area closes on its first point, as an ordinary one.
		expect(map.addAreaPoint(S, at(S, both), both)).toBe(true);
		expect(map.areas).toHaveLength(1);
		expect(map.areas[0].border).toBeUndefined();
		expect(map.canEndAlongOutline).toBe(false);
	});

	it('can end along the outline again once the free part is undone', () => {
		const map = choosing();
		map.continueDrawing();
		map.addAreaPoint(M);
		map.undoAreaPoint();
		expect(map.canEndAlongOutline).toBe(false); // the end N is still there
		map.undoAreaPoint();
		expect(map.areaPoints).toEqual([S]);
		expect(map.canEndAlongOutline).toBe(true);
		expect(map.addAreaPoint(N, at(N, both), both)).toBe(true);
		expect(map.areaChoice).not.toBeNull();

		// A new area isn't drawn freely.
		map.continueDrawing();
		map.cancelArea();
		map.addAreaPoint(S, at(S, both));
		expect(map.canEndAlongOutline).toBe(true);
	});

	it('undoes back to drawing without the end, and cancels everything', () => {
		const map = choosing();
		map.undoAreaPoint();
		expect(map.areaChoice).toBeNull();
		expect(map.areaPoints).toEqual([S]);
		expect(map.areaStartOn).toEqual(at(S, both));

		expect(map.addAreaPoint(N, at(N, both), both)).toBe(true);
		map.cancelArea();
		expect(map.areaChoice).toBeNull();
		expect(map.areaPoints).toEqual([]);
		expect(map.areaStartOn).toEqual([]);
		expect(map.areas).toEqual([]);
	});

	it('takes no point and no drag of the line while choosing', () => {
		const map = choosing();
		const choice = map.areaChoice;
		expect(map.addAreaPoint(M)).toBe('choosing');
		expect(map.closeArea()).toBe(false);
		map.startDrag({ kind: 'drawing', index: 0 });
		expect(map.drag).toBeNull();
		expect(map.areaChoice).toBe(choice);
	});

	it('refuses to pick while the areas are full', () => {
		const map = choosing();
		map.areas = [1, 2, 3].map((id) => makeArea(id, [S, M, P]));
		expect(map.chooseSide(0)).toBe(false);
		expect(map.areas).toHaveLength(3);
		expect(map.areaChoice).not.toBeNull();
	});

	it('keeps a border area when the stands are hidden, drops it when the scope switches', () => {
		const map = choosing();
		map.chooseSide(0);
		const [area] = map.areas;
		map.setStandsVisible(false);
		map.unitsVisible = false;
		expect(map.areas).toEqual([area]);

		map.apply(event('parcel', B));
		expect(map.areas).toEqual([]);
	});

	it('tells of a chosen side and a moved drawn point, not of the choosing', () => {
		let calls = 0;
		const map = choosing(both, () => calls++);
		map.setChoiceOutline(unit[0].key);
		map.continueDrawing();
		map.undoAreaPoint();
		map.addAreaPoint(N, at(N, both), both);
		expect(calls).toBe(0);
		expect(map.chooseSide(0)).toBe(true);
		expect(calls).toBe(1);

		map.startDrag({ kind: 'border', id: map.areas[0].id, index: 1 });
		map.dragTo([26.004, 58.02]); // slides along the outline
		expect(map.endDrag()).toBe(true);
		expect(calls).toBe(2);
	});

	it("restores a border area whose end still slides along its outline's ring", () => {
		const map = choosing();
		map.chooseSide(1);
		const saved = JSON.parse(JSON.stringify(map.savedMeasurements()));
		// Without the stands (as after a reload): the ring is the area's own copy.
		const { map: restored } = withParcel();
		restored.restoreMeasurements(saved);
		const strip = (m: MapState) => m.areas.map((area) => ({ ...area, id: undefined }));
		expect(strip(restored)).toEqual(strip(map));
		const endBefore = restored.areas[0].border!.end;

		const end: [number, number] = [26.0063, 58.03]; // above the north edge
		for (const m of [map, restored]) {
			m.startDrag({ kind: 'border', id: m.areas[0].id, index: 1 });
			m.dragTo(end);
			expect(m.endDrag()).toBe(true);
		}
		const [area] = restored.areas;
		expect(area.points[1][0]).toBeCloseTo(26.0063, 9);
		expect(area.points[1][1]).toBeCloseTo(58.01, 9); // on the ring, not where dropped
		expect(area.border!.end).not.toEqual(endBefore);
		expect(strip(restored)).toEqual(strip(map));
	});

	it('drops the choice with another tool or scope', () => {
		const map = choosing();
		map.setTool('measure');
		expect(map.areaChoice).toBeNull();
		expect(map.areaPoints).toEqual([]);

		const other = choosing();
		other.apply(event('parcel', B));
		expect(other.areaChoice).toBeNull();
	});
});

describe('MapState saving measurements (spec 11)', () => {
	// A square of about 589 m × 1112 m, corners counter-clockwise.
	const SW: [number, number] = [26, 58];
	const SE: [number, number] = [26.01, 58];
	const NE: [number, number] = [26.01, 58.01];
	const NW: [number, number] = [26, 58.01];

	/** A map with unit A that counts the calls of its callback. */
	function counting() {
		let calls = 0;
		const { map } = withParcel(A, () => calls++);
		return { map, calls: () => calls };
	}

	function square(map: MapState) {
		map.setTool('area');
		for (const p of [SW, SE, NE, NW]) map.addAreaPoint(p);
		map.closeArea();
	}

	function line(map: MapState) {
		map.setTool('measure');
		map.addLinePoint(SW);
		map.addLinePoint(NE);
	}

	/** Everything but the ids. */
	function withoutIds<T extends { id: number }>(items: readonly T[]) {
		return items.map((item) => ({ ...item, id: undefined }));
	}

	it('tells of a finished line, not of its first point', () => {
		const { map, calls } = counting();
		map.setTool('measure');
		map.addLinePoint(SW);
		expect(calls()).toBe(0);
		map.addLinePoint(NE);
		expect(calls()).toBe(1);
	});

	it('tells of a closed area, not of its corners, however it is closed', () => {
		const { map, calls } = counting();
		map.setTool('area');
		for (const p of [SW, SE, NE, NW]) map.addAreaPoint(p);
		map.undoAreaPoint();
		map.addAreaPoint(NW);
		expect(calls()).toBe(0);
		expect(map.closeArea()).toBe(true);
		expect(calls()).toBe(1);

		for (const p of [SW, SE, NE]) map.addAreaPoint(p);
		expect(map.addAreaPoint(SW)).toBe(true); // a click on the first corner
		expect(calls()).toBe(2);
		map.addAreaPoint(SW);
		map.cancelArea();
		expect(calls()).toBe(2);
	});

	it('tells of a moved point of a finished line or area, once per drop', () => {
		const { map, calls } = counting();
		line(map);
		square(map);
		const before = calls();

		map.startDrag({ kind: 'line', id: map.measurements[0].id, index: 1 });
		map.dragTo(SE);
		map.dragTo(NW);
		expect(calls()).toBe(before); // nothing until the drop
		expect(map.endDrag()).toBe(true);
		expect(calls()).toBe(before + 1);

		map.startDrag({ kind: 'area', id: map.areas[0].id, index: 2 });
		map.dragTo([26.02, 58.02]);
		expect(map.endDrag()).toBe(true);
		expect(calls()).toBe(before + 2);
	});

	it('does not tell of a drop without a move, a refused one, or work in progress', () => {
		const { map, calls } = counting();
		square(map);
		const [area] = map.areas;
		const before = calls();

		map.startDrag({ kind: 'area', id: area.id, index: 0 });
		expect(map.endDrag()).toBe(true); // a click
		map.startDrag({ kind: 'area', id: area.id, index: 0 });
		map.dragTo([26.005, 58.02]); // the sides would cross
		expect(map.endDrag()).toBe(false);
		map.startDrag({ kind: 'area', id: area.id, index: 0 });
		map.dragTo([26.02, 58.02]);
		map.cancelDrag(); // Escape
		expect(map.endDrag()).toBe(true);

		map.setTool('measure');
		map.addLinePoint(SW);
		map.startDrag({ kind: 'lineDrawing', index: 0 });
		map.dragTo(SE);
		map.endDrag();
		map.setTool('area');
		for (const p of [SW, SE, NE]) map.addAreaPoint(p);
		map.startDrag({ kind: 'drawing', index: 1 });
		map.dragTo(NW);
		expect(map.endDrag()).toBe(true);

		expect(calls()).toBe(before);
	});

	it('tells of a removed line or area, not of a missing one', () => {
		const { map, calls } = counting();
		line(map);
		square(map);
		const before = calls();
		map.removeMeasurement(999);
		map.removeArea(999);
		expect(calls()).toBe(before);
		map.removeMeasurement(map.measurements[0].id);
		map.removeArea(map.areas[0].id);
		expect(calls()).toBe(before + 2);
	});

	it('tells of "Eemalda kõik" only when something finished was there', () => {
		const { map, calls } = counting();
		map.setTool('measure');
		map.addLinePoint(SW); // only work in progress
		map.clearMeasurements();
		expect(calls()).toBe(0);
		expect(map.linePoints).toEqual([]);

		line(map);
		map.clearMeasurements();
		expect(calls()).toBe(2);
		expect(map.measurements).toEqual([]);
	});

	it('never tells of map events, a new conversation, a scope switch or a restore', () => {
		const { map, calls } = counting();
		line(map);
		square(map);
		const saved = map.savedMeasurements();
		const before = calls();

		map.apply(event('stands'));
		map.restoreMeasurements(saved);
		map.apply(event('parcel', B)); // drops them
		expect(map.areas).toEqual([]);
		map.apply(event('parcel', A));
		map.restoreMeasurements(saved);
		expect(map.areas).toHaveLength(1);
		map.clear();
		expect(calls()).toBe(before);
	});

	it('gives the finished lines and areas of the scope, null without one', () => {
		const map = new MapState(fakeFetchStands().fetchStands, undefined, quiet);
		expect(map.savedMeasurements()).toBeNull();

		const { map: measuring } = withParcel();
		line(measuring);
		square(measuring);
		measuring.setTool('measure');
		measuring.addLinePoint(SE); // work in progress isn't saved
		expect(measuring.savedMeasurements()).toEqual({
			version: 3,
			scope: `ky:${A}`,
			lines: [{ points: [SW, NE] }],
			areas: [{ points: [SW, SE, NE, NW] }],
			notes: []
		});
	});

	it('restores them in the same scope, with ids of its own', () => {
		const { map: before } = withParcel();
		line(before);
		square(before);
		const saved = JSON.parse(JSON.stringify(before.savedMeasurements()));

		const { map } = withParcel();
		line(map);
		map.restoreMeasurements(saved);
		expect(withoutIds(map.measurements)).toEqual(withoutIds(before.measurements));
		expect(withoutIds(map.areas)).toEqual(withoutIds(before.areas));
		// Replaced, not added; new lines and areas still get unique ids.
		expect(map.measurements).toHaveLength(1);
		line(map);
		square(map);
		const ids = [...map.measurements, ...map.areas].map((item) => item.id);
		expect(new Set(ids).size).toBe(ids.length);
	});

	it('restores nothing in another scope, without a scope, or from a bad set', () => {
		const { map: before } = withParcel();
		line(before);
		const saved = before.savedMeasurements()!;

		const { map } = withParcel(B);
		square(map);
		const areas = map.areas;
		map.restoreMeasurements(saved);
		map.restoreMeasurements({ ...saved, scope: `ky:${B}`, version: 4 });
		map.restoreMeasurements(null);
		map.restoreMeasurements('x');
		expect(map.measurements).toEqual([]);
		expect(map.areas).toBe(areas);

		const empty = new MapState(fakeFetchStands().fetchStands, undefined, quiet);
		empty.restoreMeasurements({ ...saved, scope: null });
		expect(empty.measurements).toEqual([]);
	});

	it('leaves the zoom, the unseen mark, the tool and a line being drawn alone', () => {
		const { map: before } = withParcel();
		line(before);
		const saved = before.savedMeasurements();

		const { map } = withParcel();
		map.setTool('measure');
		map.addLinePoint(SE);
		expect(map.unseen).toBe(true);
		expect(map.fitTarget).toBe('parcel');
		map.restoreMeasurements(saved);
		expect(map.measurements).toHaveLength(1);
		expect(map.unseen).toBe(true);
		expect(map.fitTarget).toBe('parcel');
		expect(map.tool).toBe('measure');
		expect(map.linePoints).toEqual([SE]);
	});
});

// --- Notes (spec 14) -------------------------------------------------------------------

describe('MapState notes (spec 14)', () => {
	const P: LonLat = [26.005, 58.005];
	const Q: LonLat = [26.007, 58.003];
	const CREATED = '2026-11-24T09:12:03.512Z';
	const EDITED = '2026-11-25T14:40:51.008Z';

	/** A map with unit A, a clock the test sets and a count of the callback's calls. */
	function noting(scope = A) {
		let calls = 0;
		let time = CREATED;
		const fake = fakeFetchStands();
		const map = new MapState(
			fake.fetchStands,
			undefined,
			quiet,
			() => calls++,
			() => new Date(time)
		);
		map.apply(event('parcel', scope));
		return {
			map,
			calls: () => calls,
			setTime: (iso: string) => {
				time = iso;
			}
		};
	}

	function addNote(map: MapState, text = 'tormimurd', at = P) {
		map.placeNote(at);
		expect(map.saveDraftNote(text)).toBe(true);
		return map.notes[map.notes.length - 1];
	}

	it('places the draft and goes back to "Vali", saving nothing', () => {
		const { map, calls } = noting();
		map.setTool('note');
		map.placeNote(P);
		expect(map.draftNote).toEqual(P);
		expect(map.tool).toBe('select');
		expect(map.notes).toEqual([]);
		expect(calls()).toBe(0);
		// Another place replaces the draft.
		map.placeNote(Q);
		expect(map.draftNote).toEqual(Q);
	});

	it('places nothing with MAX_NOTES notes', () => {
		const { map } = noting();
		for (let i = 0; i < MAX_NOTES; i++) addNote(map, `${i}`);
		expect(map.notes).toHaveLength(MAX_NOTES);
		expect(map.canAddNote).toBe(false);
		map.setTool('note');
		map.placeNote(P);
		expect(map.draftNote).toBeNull();
		expect(map.tool).toBe('note');
	});

	it('keeps the draft for a blank text', () => {
		const { map, calls } = noting();
		map.placeNote(P);
		expect(map.saveDraftNote('  \n ')).toBe(false);
		expect(map.saveDraftNote('x'.repeat(501))).toBe(false);
		expect(map.draftNote).toEqual(P);
		expect(map.notes).toEqual([]);
		expect(calls()).toBe(0);
	});

	it('adds a written draft, trimmed, dated by the clock, and saves', () => {
		const { map, calls } = noting();
		map.placeNote(P);
		expect(map.saveDraftNote('  tormimurd, ~20 puud\nkevadel koristada \n')).toBe(true);
		expect(map.draftNote).toBeNull();
		expect(map.notes).toEqual([
			{
				id: expect.any(Number),
				point: P,
				text: 'tormimurd, ~20 puud\nkevadel koristada',
				created: CREATED,
				edited: null
			}
		]);
		expect(calls()).toBe(1);
		// Without a draft there is nothing to save.
		expect(map.saveDraftNote('teine')).toBe(false);
		expect(map.notes).toHaveLength(1);
	});

	it('drops a cancelled draft without saving', () => {
		const { map, calls } = noting();
		map.placeNote(P);
		map.cancelDraftNote();
		expect(map.draftNote).toBeNull();
		expect(calls()).toBe(0);
	});

	it('gives notes ids apart from the lines and areas', () => {
		const { map } = noting();
		map.setTool('measure');
		map.addLinePoint(P);
		map.addLinePoint(Q);
		const note = addNote(map);
		expect(note.id).not.toBe(map.measurements[0].id);
	});

	it('edits a note: a new text sets edited and saves, the same text does nothing', () => {
		const { map, calls, setTime } = noting();
		const note = addNote(map);
		setTime(EDITED);
		expect(map.editNote(note.id, ' tormimurd ')).toBe(true);
		expect(map.notes[0]).toBe(note);
		expect(calls()).toBe(1);

		expect(map.editNote(note.id, 'tormimurd\nkevadel koristada')).toBe(true);
		expect(map.notes[0]).toEqual({
			...note,
			text: 'tormimurd\nkevadel koristada',
			created: CREATED,
			edited: EDITED
		});
		expect(calls()).toBe(2);

		expect(map.editNote(note.id, '   ')).toBe(false);
		expect(map.editNote(note.id + 100, 'teine')).toBe(false);
		expect(map.notes[0].text).toBe('tormimurd\nkevadel koristada');
		expect(calls()).toBe(2);
	});

	it('removes a note and saves', () => {
		const { map, calls } = noting();
		const first = addNote(map, 'üks');
		const second = addNote(map, 'kaks', Q);
		map.removeNote(first.id);
		expect(map.notes).toEqual([second]);
		expect(calls()).toBe(3);
		map.removeNote(first.id); // already gone
		expect(calls()).toBe(3);
	});

	it('drags a note: it follows the pointer, moves on the drop, keeps edited, saves once', () => {
		const { map, calls, setTime } = noting();
		const note = addNote(map);
		setTime(EDITED);
		map.editNote(note.id, 'muudetud');
		const before = map.notes[0];
		setTime('2026-11-26T10:00:00.000Z');

		map.setTool('area'); // in any tool
		map.startDrag({ kind: 'note', id: note.id });
		map.dragTo(Q);
		expect(map.sketch.notes[0].point).toEqual(Q);
		expect(map.notes[0].point).toEqual(P);
		expect(calls()).toBe(2);
		expect(map.endDrag()).toBe(true);
		expect(map.notes[0]).toEqual({ ...before, point: Q });
		expect(calls()).toBe(3);

		// Escape puts it back.
		map.startDrag({ kind: 'note', id: note.id });
		map.dragTo(P);
		map.cancelDrag();
		expect(map.notes[0].point).toEqual(Q);
		expect(calls()).toBe(3);
	});

	it('never tells of apply, clear or restoring', () => {
		const { map: before } = noting();
		addNote(before);
		const saved = before.savedMeasurements();

		const { map, calls } = noting();
		map.restoreMeasurements(saved);
		map.apply(event('stands', A));
		map.apply(event('parcel', B));
		map.clear();
		expect(calls()).toBe(0);
	});

	it('drops the notes and the draft on a scope switch and on clear()', () => {
		const { map } = noting();
		addNote(map);
		map.placeNote(Q);
		map.apply(event('parcel', B));
		expect(map.notes).toEqual([]);
		expect(map.draftNote).toBeNull();

		addNote(map);
		map.placeNote(Q);
		map.clear();
		expect(map.notes).toEqual([]);
		expect(map.draftNote).toBeNull();
	});

	it('keeps the notes and the draft while the scope stays', () => {
		const { map } = noting();
		addNote(map);
		map.placeNote(Q);
		map.apply(event('stands', A));
		map.setTool('measure');
		expect(map.notes).toHaveLength(1);
		expect(map.draftNote).toEqual(Q);
	});

	it('"Eemalda kõik" keeps the notes, and saves only when lines or areas went', () => {
		const { map, calls } = noting();
		const note = addNote(map);
		map.clearMeasurements();
		expect(calls()).toBe(1);
		expect(map.notes).toEqual([note]);

		map.setTool('measure');
		map.addLinePoint(P);
		map.addLinePoint(Q);
		map.clearMeasurements();
		expect(map.measurements).toEqual([]);
		expect(map.notes).toEqual([note]);
		expect(calls()).toBe(3);
	});

	it('saves the notes with the measurements, not the draft, and restores them', () => {
		const { map: before, setTime } = noting();
		addNote(before, 'tormimurd\nkevadel koristada');
		const second = addNote(before, 'kraav', Q);
		setTime(EDITED);
		before.editNote(second.id, 'kraav kinni');
		before.placeNote(P);
		const saved = JSON.parse(JSON.stringify(before.savedMeasurements()));
		expect(saved.notes).toHaveLength(2);

		const { map } = noting();
		addNote(map, 'replaced');
		map.placeNote(Q);
		map.restoreMeasurements(saved);
		const withoutIds = (notes: typeof map.notes) => notes.map((n) => ({ ...n, id: undefined }));
		expect(withoutIds(map.notes)).toEqual(withoutIds(before.notes));
		expect(map.draftNote).toEqual(Q); // the draft is left alone
		expect(new Set(map.notes.map(({ id }) => id)).size).toBe(2);
	});

	it('restores no notes in another scope', () => {
		const { map: before } = noting();
		addNote(before);
		const saved = before.savedMeasurements();
		const { map } = noting(B);
		map.restoreMeasurements(saved);
		expect(map.notes).toEqual([]);
	});
});

// --- Nature protection (spec 08 §8.1) ----------------------------------------------------

/** A map whose protection requests the test answers: `unit` and `property` calls apart. */
function withProtection() {
	const unit = fakeFetchProtection();
	const property = fakeFetchProtection();
	const map = new MapState(fakeFetchStands().fetchStands, fakeFetchStands().fetchStands, {
		unit: unit.fetchProtection,
		property: property.fetchProtection
	});
	return { map, unitCalls: unit.calls, propertyCalls: property.calls };
}

describe('MapState protection', () => {
	it("loads a unit's protection once its outline is on the map, and only once", async () => {
		const { map, unitCalls, propertyCalls } = withProtection();
		map.apply(event('parcel'));
		expect(unitCalls.map((c) => c.id)).toEqual([A]);
		expect(map.protectionStatus).toBe('loading');

		map.apply(event('stands'));
		map.apply(event('stand'));
		map.apply(event('parcel'));
		expect(unitCalls).toHaveLength(1);

		const found = protection('nearby');
		unitCalls[0].resolve(found);
		await settle();
		expect(map.protection).toBe(found);
		expect(map.protectionStatus).toBe('idle');
		map.apply(event('parcel'));
		expect(unitCalls).toHaveLength(1);
		expect(propertyCalls).toHaveLength(0);
	});

	it('waits for the outline: a stand highlight without one loads nothing', () => {
		const { map, unitCalls } = withProtection();
		map.apply(event('stand'));
		expect(unitCalls).toHaveLength(0);
		expect(map.protectionStatus).toBe('idle');
	});

	it("loads after a stand link that switched the map and brought its unit's outline", () => {
		const { map, unitCalls, propertyCalls } = withProtection();
		map.apply(scoped('parcel', PROPERTY, units(U1, U2)));
		map.apply({ ...scoped('stand', `ky:${A}`, collection('SJ286-14')), outline: units(A) });

		expect(map.scope).toBe(`ky:${A}`);
		expect(propertyCalls[0].signal?.aborted).toBe(true);
		expect(unitCalls.map((c) => c.id)).toEqual([A]);
	});

	it("loads a property's protection by its smallest cadastral number", () => {
		const { map, unitCalls, propertyCalls } = withProtection();
		map.apply(scoped('property', PROPERTY, collection('boundary')));
		expect(propertyCalls).toHaveLength(0); // no unit outlines yet

		map.apply(scoped('parcel', PROPERTY, units(U2, U1)));
		map.apply(scoped('stand', `ky:${U2}`, unitStands([U2, '4']))); // stays on the property
		expect(propertyCalls.map((c) => c.id)).toEqual([U1]);
		expect(unitCalls).toHaveLength(0);
	});

	it('turns the layer on by itself when something overlaps the land', async () => {
		const { map, unitCalls } = withProtection();
		map.apply(event('parcel'));
		map.consumeFit();
		map.unseen = false;
		expect(map.protectionVisible).toBe(false);

		unitCalls[0].resolve(protection('nearby', 'overlaps'));
		await settle();
		expect(map.protectionVisible).toBe(true);
		// Protection never moves the map, opens the panel or counts as unseen.
		expect(map.fitTarget).toBeNull();
		expect(map.open).toBe(false);
		expect(map.unseen).toBe(false);
	});

	it('leaves it off with only bordering and nearby features; a tick shows them', async () => {
		const { map, unitCalls } = withProtection();
		map.apply(event('parcel'));
		unitCalls[0].resolve(protection('borders', 'nearby'));
		await settle();

		expect(map.protection?.features).toHaveLength(2);
		expect(map.protectionVisible).toBe(false);
		map.setProtectionVisible(true);
		expect(map.protectionVisible).toBe(true);
		map.setProtectionVisible(false);
		expect(map.protectionVisible).toBe(false);
		expect(map.protection).not.toBeNull(); // the data stays
		expect(unitCalls).toHaveLength(1);
	});

	it('says when nothing is near, and a tick changes nothing', async () => {
		const { map, unitCalls } = withProtection();
		map.apply(event('parcel'));
		unitCalls[0].resolve(protection());
		await settle();

		expect(map.protectionStatus).toBe('empty');
		expect(map.protection).toBeNull();
		map.setProtectionVisible(true);
		expect(map.protectionVisible).toBe(false);
		expect(unitCalls).toHaveLength(1);
	});

	it('ignores a tick while loading', () => {
		const { map, unitCalls } = withProtection();
		map.apply(event('parcel'));
		map.setProtectionVisible(true);
		expect(map.protectionVisible).toBe(false);
		expect(unitCalls).toHaveLength(1);
	});

	it('says when it failed, and the next tick loads again and shows the answer', async () => {
		const { map, unitCalls } = withProtection();
		map.apply(event('parcel'));
		unitCalls[0].reject(new Error('503'));
		await settle();
		expect(map.protectionStatus).toBe('error');
		expect(map.protectionVisible).toBe(false);

		map.apply(event('stands')); // later events of the scope don't retry by themselves
		expect(unitCalls).toHaveLength(1);

		map.setProtectionVisible(true);
		expect(unitCalls).toHaveLength(2);
		expect(map.protectionStatus).toBe('loading');
		unitCalls[1].resolve(protection('nearby'));
		await settle();
		expect(map.protectionStatus).toBe('idle');
		expect(map.protectionVisible).toBe(true); // asked for, so shown though only nearby
	});

	it('drops the answer of a scope the map has left, and resets', async () => {
		const { map, unitCalls } = withProtection();
		map.apply(event('parcel', A));
		map.apply(event('parcel', B));

		expect(unitCalls[0].signal?.aborted).toBe(true);
		expect(unitCalls.map((c) => c.id)).toEqual([A, B]);
		unitCalls[0].resolve(protection('overlaps'));
		await settle();
		expect(map.protection).toBeNull();
		expect(map.protectionVisible).toBe(false);
		expect(map.protectionStatus).toBe('loading'); // B's own request

		unitCalls[1].resolve(protection('overlaps'));
		await settle();
		expect(map.protectionVisible).toBe(true);
		map.apply(event('parcel', A)); // back to A: a new scope, loaded again
		expect(map.protection).toBeNull();
		expect(map.protectionVisible).toBe(false);
		expect(map.protectionStatus).toBe('loading');
		expect(unitCalls).toHaveLength(3);
	});

	it('a new conversation cancels and resets it', async () => {
		const { map, unitCalls } = withProtection();
		map.apply(event('parcel'));
		map.clear();
		expect(unitCalls[0].signal?.aborted).toBe(true);
		expect(map.protectionStatus).toBe('idle');

		unitCalls[0].resolve(protection('overlaps'));
		await settle();
		expect(map.protection).toBeNull();
		expect(map.protectionVisible).toBe(false);
	});

	it('loads nothing in search scope', () => {
		const { map, unitCalls, propertyCalls } = withProtection();
		map.apply(scoped('matches', SEARCH, units(U1, A)));
		map.setProtectionVisible(true);
		expect(unitCalls).toHaveLength(0);
		expect(propertyCalls).toHaveLength(0);
		expect(map.protectionVisible).toBe(false);
	});

	it("loads it again when a saved chat's events are replayed", async () => {
		const { map, propertyCalls } = withProtection();
		const saved = [
			scoped('parcel', PROPERTY, units(U1, U2)),
			scoped('property', PROPERTY, collection('boundary')),
			scoped('stands', PROPERTY, unitStands([U1, '1']))
		];
		for (const e of saved) map.apply(e);
		propertyCalls[0].resolve(protection('overlaps'));
		await settle();
		expect(map.protectionVisible).toBe(true);

		map.clear(); // the user opens it again
		for (const e of saved) map.apply(e);
		expect(propertyCalls.map((c) => c.id)).toEqual([U1, U1]);
		propertyCalls[1].resolve(protection('overlaps'));
		await settle();
		expect(map.protectionVisible).toBe(true);
	});
});

// --- Forest notifications (spec 13 §8.1) -------------------------------------------------

/** Notifications of these legend groups, on stands 1, 2, … */
function notifications(...groups: NotificationGroup[]): NotificationCollection {
	return {
		type: 'FeatureCollection',
		features: groups.map((group, i) => ({
			type: 'Feature',
			geometry: { type: 'Polygon', coordinates: [] },
			properties: {
				number: `5000124868${i}`,
				cadastral_id: A,
				stand: String(i + 1),
				work_type: 'lageraie',
				work_code: 'LR',
				group,
				area_ha: 0.58,
				volume_m3: null,
				decided: '2026-10-13',
				valid_until: '2028-10-12'
			}
		}))
	};
}

/** A map whose notification requests the test answers: `unit` and `property` calls apart. */
function withNotifications() {
	const unit = fakeFetchNotifications();
	const property = fakeFetchNotifications();
	const map = new MapState(fakeFetchStands().fetchStands, fakeFetchStands().fetchStands, {
		...quiet,
		property: fakeFetchProtection().fetchProtection,
		notifications: unit.fetchNotifications,
		propertyNotifications: property.fetchNotifications
	});
	return { map, unitCalls: unit.calls, propertyCalls: property.calls };
}

describe('MapState notifications', () => {
	it("loads a unit's notifications once its outline is on the map, and only once", async () => {
		const { map, unitCalls, propertyCalls } = withNotifications();
		map.apply(event('parcel'));
		expect(unitCalls.map((c) => c.id)).toEqual([A]);
		expect(map.notificationsStatus).toBe('loading');

		map.apply(event('stands'));
		map.apply(event('stand'));
		map.apply(event('parcel'));
		expect(unitCalls).toHaveLength(1);

		const found = notifications('clear_cut', 'tending');
		unitCalls[0].resolve(found);
		await settle();
		expect(map.notifications).toBe(found);
		expect(map.notificationsStatus).toBe('idle');
		map.apply(event('parcel'));
		expect(unitCalls).toHaveLength(1);
		expect(propertyCalls).toHaveLength(0);
	});

	it('waits for the outline: a stand highlight without one loads nothing', () => {
		const { map, unitCalls } = withNotifications();
		map.apply(event('stand'));
		expect(unitCalls).toHaveLength(0);
		expect(map.notificationsStatus).toBe('idle');
	});

	it("loads after a stand link that switched the map and brought its unit's outline", () => {
		const { map, unitCalls, propertyCalls } = withNotifications();
		map.apply(scoped('parcel', PROPERTY, units(U1, U2)));
		map.apply({ ...scoped('stand', `ky:${A}`, collection('SJ286-14')), outline: units(A) });

		expect(map.scope).toBe(`ky:${A}`);
		expect(propertyCalls[0].signal?.aborted).toBe(true);
		expect(unitCalls.map((c) => c.id)).toEqual([A]);
	});

	it("loads a property's notifications by its smallest cadastral number", () => {
		const { map, unitCalls, propertyCalls } = withNotifications();
		map.apply(scoped('property', PROPERTY, collection('boundary')));
		expect(propertyCalls).toHaveLength(0); // no unit outlines yet

		map.apply(scoped('parcel', PROPERTY, units(U2, U1)));
		map.apply(scoped('stand', `ky:${U2}`, unitStands([U2, '4']))); // stays on the property
		expect(propertyCalls.map((c) => c.id)).toEqual([U1]);
		expect(unitCalls).toHaveLength(0);
	});

	it('stays off when they arrive, never moving the map; a tick shows them', async () => {
		const { map, unitCalls } = withNotifications();
		map.apply(event('parcel'));
		map.consumeFit();
		map.unseen = false;

		unitCalls[0].resolve(notifications('clear_cut', 'clear_cut', 'regeneration'));
		await settle();
		expect(map.notifications?.features).toHaveLength(3);
		expect(map.notificationsVisible).toBe(false);
		// Notifications never move the map, open the panel or count as unseen.
		expect(map.fitTarget).toBeNull();
		expect(map.open).toBe(false);
		expect(map.unseen).toBe(false);

		map.setNotificationsVisible(true);
		expect(map.notificationsVisible).toBe(true);
		map.setNotificationsVisible(false);
		expect(map.notificationsVisible).toBe(false);
		expect(map.notifications).not.toBeNull(); // the data stays
		expect(unitCalls).toHaveLength(1);
		expect(map.fitTarget).toBeNull();
	});

	it('is independent of the protection checkbox', async () => {
		const protectionFake = fakeFetchProtection();
		const notificationFake = fakeFetchNotifications();
		const map = new MapState(fakeFetchStands().fetchStands, undefined, {
			unit: protectionFake.fetchProtection,
			notifications: notificationFake.fetchNotifications
		});
		map.apply(event('parcel'));
		protectionFake.calls[0].resolve(protection('overlaps'));
		notificationFake.calls[0].resolve(notifications('other'));
		await settle();

		expect(map.protectionVisible).toBe(true); // protection on the land turns on by itself
		expect(map.notificationsVisible).toBe(false);
		map.setNotificationsVisible(true);
		map.setProtectionVisible(false);
		expect(map.notificationsVisible).toBe(true);
	});

	it('says when the land has none, and a tick changes nothing', async () => {
		const { map, unitCalls } = withNotifications();
		map.apply(event('parcel'));
		unitCalls[0].resolve(notifications());
		await settle();

		expect(map.notificationsStatus).toBe('empty');
		expect(map.notifications).toBeNull();
		map.setNotificationsVisible(true);
		expect(map.notificationsVisible).toBe(false);
		expect(unitCalls).toHaveLength(1);
	});

	it('ignores a tick while loading', () => {
		const { map, unitCalls } = withNotifications();
		map.apply(event('parcel'));
		map.setNotificationsVisible(true);
		expect(map.notificationsVisible).toBe(false);
		expect(unitCalls).toHaveLength(1);
	});

	it('says when it failed, and the next tick loads again and shows the answer', async () => {
		const { map, unitCalls } = withNotifications();
		map.apply(event('parcel'));
		unitCalls[0].reject(new Error('503'));
		await settle();
		expect(map.notificationsStatus).toBe('error');
		expect(map.notificationsVisible).toBe(false);

		map.apply(event('stands')); // later events of the scope don't retry by themselves
		expect(unitCalls).toHaveLength(1);

		map.setNotificationsVisible(true);
		expect(unitCalls).toHaveLength(2);
		expect(map.notificationsStatus).toBe('loading');
		unitCalls[1].resolve(notifications('tending'));
		await settle();
		expect(map.notificationsStatus).toBe('idle');
		expect(map.notificationsVisible).toBe(true); // asked for, so shown
	});

	it('drops the answer of a scope the map has left, and resets', async () => {
		const { map, unitCalls } = withNotifications();
		map.apply(event('parcel', A));
		map.apply(event('parcel', B));

		expect(unitCalls[0].signal?.aborted).toBe(true);
		expect(unitCalls.map((c) => c.id)).toEqual([A, B]);
		unitCalls[0].resolve(notifications('clear_cut'));
		await settle();
		expect(map.notifications).toBeNull();
		expect(map.notificationsStatus).toBe('loading'); // B's own request

		unitCalls[1].resolve(notifications('clear_cut'));
		await settle();
		map.setNotificationsVisible(true);
		expect(map.notificationsVisible).toBe(true);
		map.apply(event('parcel', A)); // back to A: a new scope, loaded again, off
		expect(map.notifications).toBeNull();
		expect(map.notificationsVisible).toBe(false);
		expect(map.notificationsStatus).toBe('loading');
		expect(unitCalls).toHaveLength(3);
	});

	it('a new conversation cancels and resets it', async () => {
		const { map, unitCalls } = withNotifications();
		map.apply(event('parcel'));
		map.clear();
		expect(unitCalls[0].signal?.aborted).toBe(true);
		expect(map.notificationsStatus).toBe('idle');

		unitCalls[0].resolve(notifications('clear_cut'));
		await settle();
		expect(map.notifications).toBeNull();
		expect(map.notificationsVisible).toBe(false);
	});

	it('loads nothing in search scope', () => {
		const { map, unitCalls, propertyCalls } = withNotifications();
		map.apply(scoped('matches', SEARCH, units(U1, A)));
		map.setNotificationsVisible(true);
		expect(unitCalls).toHaveLength(0);
		expect(propertyCalls).toHaveLength(0);
		expect(map.notificationsVisible).toBe(false);
		expect(map.notificationsStatus).toBe('idle');
	});

	it("loads them again, still off, when a saved chat's events are replayed", async () => {
		const { map, propertyCalls } = withNotifications();
		const saved = [
			scoped('parcel', PROPERTY, units(U1, U2)),
			scoped('property', PROPERTY, collection('boundary')),
			scoped('stands', PROPERTY, unitStands([U1, '1']))
		];
		for (const e of saved) map.apply(e);
		propertyCalls[0].resolve(notifications('clear_cut'));
		await settle();
		map.setNotificationsVisible(true);

		map.clear(); // the user opens it again
		for (const e of saved) map.apply(e);
		expect(propertyCalls.map((c) => c.id)).toEqual([U1, U1]);
		propertyCalls[1].resolve(notifications('clear_cut'));
		await settle();
		expect(map.notifications?.features).toHaveLength(1);
		expect(map.notificationsVisible).toBe(false);
	});
});
