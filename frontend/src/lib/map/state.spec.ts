import { describe, expect, it } from 'vitest';
import type { FeatureCollection, MapEvent, MapLayer } from '../chat/types';
import { MapState } from './state.svelte';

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
	return { type: 'map', layer, cadastral_id, geojson, highlight };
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

/** Let the awaiting `#loadStands` continue. */
const settle = () => new Promise((resolve) => setTimeout(resolve));

function withParcel(id = A) {
	const fake = fakeFetchStands();
	const map = new MapState(fake.fetchStands);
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

		expect(map.cadastralId).toBe(A);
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
		expect(map.cadastralId).toBe(B);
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
		expect(map.cadastralId).toBe(B);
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
		expect(map.cadastralId).toBe(B);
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
		expect(map.cadastralId).toBeNull();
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
		expect(map.cadastralId).toBe(B);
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
		expect(map.cadastralId).toBe(A);
		expect(map.fitTarget).toBeNull();
	});
});
