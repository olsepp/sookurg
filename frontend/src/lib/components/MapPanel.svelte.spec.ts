import { describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import type { FeatureCollection, MapEvent, MapLayer } from '#lib/chat/types.js';
import { MapState } from '#lib/map/state.svelte.js';
import MapPanel from './MapPanel.svelte';
// The app's styles: the map only gets a size from them (and the measuring test clicks it).
import '../../routes/layout.css';

/** A small square around `[lon, lat]`, with `properties`. */
function square(lon: number, lat: number, properties: Record<string, unknown>) {
	const d = 0.002;
	const ring = [
		[lon, lat],
		[lon + d, lat],
		[lon + d, lat + d],
		[lon, lat + d],
		[lon, lat]
	];
	return {
		type: 'Feature' as const,
		geometry: { type: 'Polygon', coordinates: [ring] },
		properties
	};
}

function collection(...features: ReturnType<typeof square>[]): FeatureCollection {
	return { type: 'FeatureCollection', features };
}

function event(layer: MapLayer, scope: string, geojson: FeatureCollection): MapEvent {
	const cadastral_id = scope.startsWith('ky:') ? scope.slice(3) : null;
	return { type: 'map', layer, scope, cadastral_id, geojson, highlight: null, outline: null };
}

function panel(map: MapState) {
	return render(MapPanel, { props: { map, onclose: () => {} } });
}

const noStands = async () => collection();

describe('MapPanel', () => {
	it('shows one unit with its checkboxes', async () => {
		const map = new MapState(noStands, noStands);
		map.apply(event('parcel', 'ky:21401:001:0123', collection(square(26, 58, {}))));
		panel(map);

		await expect.element(page.getByRole('heading')).toHaveTextContent('Kaart · 21401:001:0123');
		await expect.element(page.getByLabelText('Katastriüksus', { exact: true })).toBeChecked();
		await expect.element(page.getByLabelText('Eraldised')).toBeEnabled();
		expect(page.getByLabelText('Kinnistu').elements()).toHaveLength(0);
	});

	it("shows a property's layers and hides one without dropping it", async () => {
		const map = new MapState(noStands, noStands);
		const scope = 'kinnistu:641740';
		const units = collection(
			square(26, 58, { cadastral_id: '20301:002:0962', name: 'Kõnnu' }),
			square(26.01, 58, { cadastral_id: '20301:002:0963', name: 'Kõnnu' })
		);
		map.apply(event('parcel', scope, units));
		map.apply(event('property', scope, collection(square(26, 58, { name: 'Kõnnu' }))));
		panel(map);

		await expect
			.element(page.getByRole('heading'))
			.toHaveTextContent('Kaart · Kõnnu · 2 katastriüksust');
		const boundary = page.getByLabelText('Kinnistu');
		await expect.element(boundary).toBeChecked();
		await boundary.click();
		expect(map.propertyVisible).toBe(false);
		expect(map.property).not.toBeNull();
		await expect.element(page.getByLabelText('Katastriüksused')).toBeChecked();
	});

	it('lists the search matches instead of the layer checkboxes', async () => {
		const map = new MapState(noStands, noStands);
		const matches = collection(
			square(24, 57.9, { n: 1, name: 'Kõnnu', municipality: 'Tõrva vald' }),
			square(27, 59, { n: 2, name: 'Kõnnu', municipality: 'Kanepi vald' })
		);
		map.apply(event('matches', 'otsing:Kõnnu|', matches));
		panel(map);

		await expect.element(page.getByRole('heading')).toHaveTextContent('Kaart · otsingu vasted');
		const rows = page.getByRole('list', { name: 'Otsingu vasted' }).getByRole('button');
		await expect.element(rows.nth(0)).toHaveTextContent('Kõnnu, Tõrva vald');
		await expect.element(rows.nth(1)).toHaveTextContent('Kõnnu, Kanepi vald');
		expect(page.getByLabelText('Eraldised').elements()).toHaveLength(0);
		await rows.nth(1).click(); // zooms; must not choose or change the map state
		expect(map.matches).toBe(matches);
	});

	it('measures between two clicked points and switches the unit', async () => {
		const map = new MapState(noStands, noStands);
		map.apply(event('parcel', 'ky:21401:001:0123', collection(square(26, 58, {}))));
		panel(map);

		const select = page.getByRole('button', { name: 'Vali' });
		const measure = page.getByRole('button', { name: 'Mõõda' });
		await expect.element(select).toHaveAttribute('aria-pressed', 'true');
		await measure.click();
		await expect.element(measure).toHaveAttribute('aria-pressed', 'true');
		await expect.element(page.getByText('Klõpsa kaardil alguspunkti.')).toBeVisible();

		// Below the control box and the zoom buttons. A single click waits out a double click,
		// so each point is awaited before the next click.
		const area = page.getByRole('region', { name: 'Kaart' });
		const { width, height } = area.element().getBoundingClientRect();
		await area.click({ position: { x: width / 2 - 40, y: height - 60 } });
		await expect.poll(() => map.measureStart).not.toBeNull();
		await expect.element(page.getByText('Klõpsa lõpp-punkti.')).toBeVisible();
		await area.click({ position: { x: width / 2 + 40, y: height - 60 } });
		await expect.poll(() => map.measurements.length).toBe(1);

		const rows = page.getByRole('list', { name: 'Mõõtmised' }).getByRole('listitem');
		await expect.element(rows.nth(0)).toHaveTextContent(/^[\d\s]+ m\s*✕$/);
		await page.getByRole('group', { name: 'Mõõtühik' }).getByRole('button', { name: 'km' }).click();
		await expect.element(rows.nth(0)).toHaveTextContent(/^\d+,\d\d km\s*✕$/);

		// Back in the select tool the line stays, until its ✕.
		await select.click();
		await expect.element(rows.nth(0)).toBeVisible();
		await page.getByRole('button', { name: 'Eemalda mõõtmine' }).click();
		expect(map.measurements).toEqual([]);
		expect(page.getByRole('list', { name: 'Mõõtmised' }).elements()).toHaveLength(0);
	});

	it('numbers several lines, removes one or all, and says when it is full', async () => {
		const map = new MapState(noStands, noStands);
		map.apply(event('parcel', 'ky:21401:001:0123', collection(square(26, 58, {}))));
		panel(map);
		await page.getByRole('button', { name: 'Mõõda' }).click();
		for (let i = 0; i < 5; i++) {
			map.addMeasurePoint([26, 58]);
			map.addMeasurePoint([26, 58 + 0.01 * (i + 1)]);
		}

		const rows = page.getByRole('list', { name: 'Mõõtmised' }).getByRole('listitem');
		await expect.element(rows.nth(4)).toBeVisible();
		await expect.element(rows.nth(0)).toHaveTextContent(/^1\s*\d+ m\s*✕$/);
		await expect
			.element(page.getByText('Kõige rohkem 5 mõõtmist.', { exact: false }))
			.toBeVisible();

		await page.getByRole('button', { name: 'Eemalda mõõtmine 2' }).click();
		expect(map.measurements).toHaveLength(4);
		await expect.element(page.getByText('Klõpsa kaardil alguspunkti.')).toBeVisible();

		await page.getByRole('button', { name: 'Eemalda kõik' }).click();
		expect(map.measurements).toEqual([]);
	});

	it('Escape drops the line being drawn before it closes anything', async () => {
		const map = new MapState(noStands, noStands);
		map.apply(event('parcel', 'ky:21401:001:0123', collection(square(26, 58, {}))));
		let closed = false;
		render(MapPanel, { props: { map, onclose: () => (closed = true) } });
		map.setTool('measure');
		map.addMeasurePoint([26, 58]);
		map.addMeasurePoint([26, 58.01]);
		map.addMeasurePoint([26, 58]);

		await userEvent.keyboard('{Escape}');
		expect(map.measureStart).toBeNull();
		expect(map.measurements).toHaveLength(1);
		expect(closed).toBe(false);
		await userEvent.keyboard('{Escape}');
		expect(closed).toBe(true);
	});
});
