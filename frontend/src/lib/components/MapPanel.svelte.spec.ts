import { beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { fromLonLat } from 'ol/proj';
import type { FeatureCollection, MapEvent, MapLayer } from '#lib/chat/types.js';
import {
	formatArea,
	MAX_LINE_POINTS,
	outlinesOf,
	snap,
	type LonLat,
	type Outline,
	type OutlineOwner
} from '#lib/map/measure.js';
import { MAX_NOTES, noteDate, type MapNote } from '#lib/map/notes.js';
import type { NotificationCollection, NotificationGroup } from '#lib/map/notifications.js';
import type { ProtectionCollection, ProtectionKind } from '#lib/map/protection.js';
import { toSaved } from '#lib/map/saved.js';
import { MapSplit } from '#lib/map/split.svelte.js';
import { GpsTracker } from '#lib/map/gps.svelte.js';
import { MapState } from '#lib/map/state.svelte.js';
import { fakeFetch, json } from '#lib/testing.js';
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

/**
 * Renders the panel and waits until it has slid in: a click while it still moves can miss
 * (the target is measured, then the panel moves on).
 */
async function panel(
	map: MapState,
	onclose: () => void = () => {},
	split?: MapSplit,
	gps?: GpsTracker,
	busy = false
) {
	// As the chat's row: side by side, the panel has its height from it.
	const target = document.body.appendChild(document.createElement('div'));
	target.className = '@container flex h-dvh justify-end';
	const result = render(MapPanel, { target, props: { map, onclose, split, gps, busy } });
	const aside = document.querySelector('aside')!;
	await new Promise(requestAnimationFrame); // the intro has started by now
	await expect.poll(() => aside.getAnimations().length).toBe(0);
	return result;
}

const noStands = async () => collection();

/** Opens the distance button's menu and picks the row `name`. */
async function pickLineTool(name: 'Sirgjoon' | 'Murdjoon' | 'GPS-rada') {
	await page.getByRole('button', { name: 'Mõõda kaugust' }).click();
	await page.getByRole('menuitemradio', { name }).click();
}
/** No protection near and no forest notifications on the land: no request leaves the test. */
const nothingNear = {
	unit: async () => protection(),
	property: async () => protection(),
	notifications: async () => collection() as NotificationCollection,
	propertyNotifications: async () => collection() as NotificationCollection
};

/** Protection features around 26, 58, of these kinds and relations. */
function protection(...found: [ProtectionKind, string, string][]): ProtectionCollection {
	return collection(
		...found.map(([kind, label, relation], i) =>
			square(26 + i * 0.001, 58, {
				kind,
				label,
				name: `${label} ${i + 1}`,
				relation,
				distance_m: relation === 'nearby' ? 20 : 0,
				overlap_pct: relation === 'overlaps' ? 50 : 0
			})
		)
	) as ProtectionCollection;
}

/** A protection fetcher the test answers by hand. */
function pending() {
	const answers: { resolve: (p: ProtectionCollection) => void; reject: (e: Error) => void }[] = [];
	const fetchProtection = () =>
		new Promise<ProtectionCollection>((resolve, reject) => answers.push({ resolve, reject }));
	return { answers, fetchProtection };
}

const UNIT = 'ky:21401:001:0123';
const protectionBox = () => page.getByRole('checkbox', { name: /^Looduskaitse/ });

function fakeGps(options: { secure?: boolean; supported?: boolean } = {}) {
	let success: PositionCallback | null = null;
	const geolocation = {
		watchPosition: vi.fn((ok: PositionCallback) => {
			success = ok;
			return 1;
		}),
		clearWatch: vi.fn(() => {
			success = null;
		})
	};
	const gps = new GpsTracker({
		geolocation: options.supported === false ? null : geolocation,
		secure: options.secure ?? true,
		screenLock: { kind: 'none', onchange: null, acquire: async () => false, release() {} }
	});
	const fix = (point: LonLat, accuracy = 6) =>
		success?.({
			coords: { longitude: point[0], latitude: point[1], accuracy }
		} as GeolocationPosition);
	return { gps, geolocation, fix };
}

function unitMap() {
	const map = new MapState(noStands, noStands, nothingNear);
	map.apply(event('parcel', 'ky:A', collection(square(26, 58, {}))));
	return map;
}

const myPosition = () => page.getByRole('button', { name: 'Minu asukoht' });

/** The map beside the chat (`lg`); the phone layout has its own tests, at the end. */
const WIDE = [1200, 800] as const;
const PHONE = [390, 844] as const;

describe('MapPanel', () => {
	beforeEach(() => page.viewport(...WIDE));

	it('has a width handle beside the chat: arrow keys resize, a double click resets', async () => {
		const saved: (string | null)[] = [];
		const split = new MapSplit({ read: () => null, write: (value) => saved.push(value) });
		split.rowWidth = 1000;
		const map = new MapState(noStands, noStands, nothingNear);
		map.apply(event('parcel', UNIT, collection(square(26, 58, {}))));
		await panel(map, () => {}, split);

		const aside = document.querySelector('aside')!;
		const handle = page.getByRole('separator', { name: 'Kaardi laius' });
		await expect.element(handle).toHaveAttribute('aria-valuenow', '55');
		expect(aside.getBoundingClientRect().width).toBeCloseTo(550, 0);

		handle.element().focus();
		await userEvent.keyboard('{ArrowLeft}');
		expect(split.width).toBe(582);
		expect(saved).toEqual(['0.582']);
		await expect.poll(() => aside.getBoundingClientRect().width).toBeCloseTo(582, 0);

		// Sent directly: the handle is a few pixels wide.
		handle.element().dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
		expect(split.share).toBeNull();
		await expect.element(handle).toHaveAttribute('aria-valuenow', '55');
	});

	it('hides each line on the map with its own eye, or all at once', async () => {
		const map = new MapState(noStands, noStands, nothingNear);
		map.apply(event('parcel', UNIT, collection(square(26, 58, {}))));
		for (const lat of [58.0005, 58.001]) {
			map.addLinePoint([26.0005, lat]);
			map.addLinePoint([26.0015, lat]);
		}
		await panel(map);
		const [first, second] = map.measurements;

		const one = page.getByRole('button', { name: 'Peida mõõtmine 1 kaardil' });
		const two = page.getByRole('button', { name: 'Peida mõõtmine 2 kaardil' });
		const all = page.getByRole('button', { name: 'Peida kõik mõõtmised kaardil' });
		await one.click();
		expect([...map.hidden]).toEqual([first.id]);
		await expect.element(one).toHaveAttribute('aria-pressed', 'true');
		await expect.element(two).toHaveAttribute('aria-pressed', 'false');
		await expect.element(all).toHaveAttribute('aria-pressed', 'false');
		// Still listed.
		const rows = page.getByRole('list', { name: 'Mõõtmised' }).getByRole('listitem');
		expect(rows.elements()).toHaveLength(2);

		await all.click();
		expect([...map.hidden].sort()).toEqual([first.id, second.id].sort());
		await expect.element(two).toHaveAttribute('aria-pressed', 'true');
		await expect.element(all).toHaveAttribute('aria-pressed', 'true');

		await all.click();
		expect(map.hidden.size).toBe(0);
		await expect.element(one).toHaveAttribute('aria-pressed', 'false');
	});

	it('has one eye for a single measurement, no "all" eye', async () => {
		const map = new MapState(noStands, noStands, nothingNear);
		map.apply(event('parcel', UNIT, collection(square(26, 58, {}))));
		map.addLinePoint([26.0005, 58.0005]);
		map.addLinePoint([26.0015, 58.0015]);
		await panel(map);

		await page.getByRole('button', { name: 'Peida mõõtmine kaardil' }).click();
		expect(map.allHidden).toBe(true);
		const all = page.getByRole('button', { name: 'Peida kõik mõõtmised kaardil' });
		expect(all.elements()).toHaveLength(0);
	});

	it('has no width handle without a split (full screen)', async () => {
		const map = new MapState(noStands, noStands, nothingNear);
		map.apply(event('parcel', UNIT, collection(square(26, 58, {}))));
		await panel(map);
		expect(page.getByRole('separator').elements()).toHaveLength(0);
	});

	it('zooms with its own + / − buttons, and disables + at the closest zoom', async () => {
		const map = new MapState(noStands, noStands, nothingNear);
		// A small unit: opening zooms to it at level 17, one below the closest.
		map.apply(event('parcel', UNIT, collection(square(26, 58, {}))));
		await panel(map);

		const zoom = page.getByRole('group', { name: 'Suumimine' });
		const zoomIn = zoom.getByRole('button', { name: 'Suurenda' });
		await expect.element(zoomIn).toBeEnabled();
		await zoomIn.click();
		await expect.element(zoomIn).toBeDisabled();
		await expect.element(zoom.getByRole('button', { name: 'Vähenda' })).toBeEnabled();
		expect(document.querySelector('.ol-zoom')).toBeNull(); // OpenLayers' own is gone
	});

	it('shows one unit with its checkboxes', async () => {
		const map = new MapState(noStands, noStands, nothingNear);
		map.apply(event('parcel', 'ky:21401:001:0123', collection(square(26, 58, {}))));
		await panel(map);

		await expect.element(page.getByRole('heading')).toHaveTextContent('Kaart · 21401:001:0123');
		await expect.element(page.getByLabelText('Katastriüksus', { exact: true })).toBeChecked();
		await expect.element(page.getByLabelText('Eraldised')).toBeEnabled();
		expect(page.getByLabelText('Kinnistu').elements()).toHaveLength(0);
	});

	it("shows a property's layers and hides one without dropping it", async () => {
		const map = new MapState(noStands, noStands, nothingNear);
		const scope = 'kinnistu:641740';
		const units = collection(
			square(26, 58, { cadastral_id: '20301:002:0962', name: 'Kõnnu' }),
			square(26.01, 58, { cadastral_id: '20301:002:0963', name: 'Kõnnu' })
		);
		map.apply(event('parcel', scope, units));
		map.apply(event('property', scope, collection(square(26, 58, { name: 'Kõnnu' }))));
		await panel(map);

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
		const map = new MapState(noStands, noStands, nothingNear);
		const matches = collection(
			square(24, 57.9, { n: 1, name: 'Kõnnu', municipality: 'Tõrva vald' }),
			square(27, 59, { n: 2, name: 'Kõnnu', municipality: 'Kanepi vald' })
		);
		map.apply(event('matches', 'otsing:Kõnnu|', matches));
		await panel(map);

		await expect.element(page.getByRole('heading')).toHaveTextContent('Kaart · otsingu vasted');
		const rows = page.getByRole('list', { name: 'Otsingu vasted' }).getByRole('button');
		await expect.element(rows.nth(0)).toHaveTextContent('Kõnnu, Tõrva vald');
		await expect.element(rows.nth(1)).toHaveTextContent('Kõnnu, Kanepi vald');
		expect(page.getByLabelText('Eraldised').elements()).toHaveLength(0);
		expect(protectionBox().elements()).toHaveLength(0);
		await rows.nth(1).click(); // zooms; must not choose or change the map state
		expect(map.matches).toBe(matches);
	});

	it('measures between two clicked points and switches the unit', async () => {
		const map = new MapState(noStands, noStands, nothingNear);
		map.apply(event('parcel', 'ky:21401:001:0123', collection(square(26, 58, {}))));
		await panel(map);

		const select = page.getByRole('button', { name: 'Vali' });
		const measure = page.getByRole('button', { name: 'Mõõda kaugust' });
		await expect.element(select).toHaveAttribute('aria-pressed', 'true');
		await pickLineTool('Sirgjoon');
		await expect.element(measure).toHaveAttribute('aria-pressed', 'true');
		await expect.element(page.getByText('Klõpsa kaardil alguspunkti.')).toBeVisible();

		// Below the control box and the zoom buttons. A single click waits out a double click,
		// so each point is awaited before the next click.
		const area = page.getByRole('region', { name: 'Kaart' });
		const { width, height } = area.element().getBoundingClientRect();
		await area.click({ position: { x: width / 2 - 40, y: height - 60 } });
		await expect.poll(() => map.linePoints.length).toBe(1);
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
		await expect.element(page.getByRole('list', { name: 'Mõõtmised' })).not.toBeInTheDocument();
	});

	it('has a ticked "Haaku piiridele" checkbox in the measuring tools that turns snapping off', async () => {
		const map = new MapState(noStands, noStands, nothingNear);
		map.apply(event('parcel', 'ky:21401:001:0123', collection(square(26, 58, {}))));
		await panel(map);

		const snapping = page.getByRole('checkbox', { name: 'Haaku piiridele' });
		expect(snapping.elements()).toHaveLength(0);
		await pickLineTool('Sirgjoon');
		await expect.element(snapping).toBeChecked();

		await snapping.click();
		await expect.element(snapping).not.toBeChecked();
		expect(map.snapping).toBe(false);
		await snapping.click();
		expect(map.snapping).toBe(true);

		// The area tool snaps too (spec 10 §6.1); the select tool doesn't measure.
		await page.getByRole('button', { name: 'Mõõda pindala' }).click();
		await expect.element(snapping).toBeChecked();
		await page.getByRole('button', { name: 'Vali' }).click();
		await expect.element(snapping).not.toBeInTheDocument();
	});

	it('numbers several lines, removes one or all, and says when it is full', async () => {
		const map = new MapState(noStands, noStands, nothingNear);
		map.apply(event('parcel', 'ky:21401:001:0123', collection(square(26, 58, {}))));
		await panel(map);
		await pickLineTool('Sirgjoon');
		for (let i = 0; i < 5; i++) {
			map.addLinePoint([26, 58]);
			map.addLinePoint([26, 58 + 0.01 * (i + 1)]);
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

	it('shows why the measurements could not be saved until it is cleared', async () => {
		const map = new MapState(noStands, noStands, nothingNear);
		map.apply(event('parcel', UNIT, collection(square(26, 58, {}))));
		await panel(map);
		const error = page.getByText('Mõõtmisi ja märkmeid ei õnnestunud salvestada.');

		map.measurementsSaveError = 'Mõõtmisi ja märkmeid ei õnnestunud salvestada.';
		await expect.element(error).toBeVisible(); // in the select tool, with nothing measured
		await expect.element(error).toHaveClass(/text-red-700/);

		await pickLineTool('Sirgjoon');
		map.addLinePoint([26, 58]);
		map.addLinePoint([26, 58.01]);
		await expect.element(error).toBeVisible();

		map.measurementsSaveError = null;
		await expect.element(error).not.toBeInTheDocument();
		await expect.element(page.getByText('Mõõtmine', { exact: true })).toBeVisible();
	});

	it('Escape drops the line being drawn before it closes anything', async () => {
		const map = new MapState(noStands, noStands, nothingNear);
		map.apply(event('parcel', 'ky:21401:001:0123', collection(square(26, 58, {}))));
		let closed = false;
		await panel(map, () => (closed = true));
		map.setTool('measure');
		map.addLinePoint([26, 58]);
		map.addLinePoint([26, 58.01]);
		map.addLinePoint([26, 58]);

		await userEvent.keyboard('{Escape}');
		expect(map.linePoints).toEqual([]);
		expect(map.measurements).toHaveLength(1);
		expect(closed).toBe(false);
		await userEvent.keyboard('{Escape}');
		expect(closed).toBe(true);
	});

	it('has the tools as icon buttons in the bottom-left corner', async () => {
		const map = new MapState(noStands, noStands, nothingNear);
		await panel(map);

		const tools = page.getByRole('group', { name: 'Tööriist' });
		const buttons = tools.getByRole('button');
		await expect.element(buttons.nth(3)).toBeVisible();
		expect(buttons.elements().map((b) => b.getAttribute('aria-label'))).toEqual([
			'Vali',
			'Mõõda kaugust',
			'Mõõda pindala',
			'Lisa märge'
		]);
		expect(buttons.elements().map((b) => b.textContent?.trim())).toEqual(['', '', '', '']);

		const box = tools.element().getBoundingClientRect();
		const mapBox = page.getByRole('region', { name: 'Kaart' }).element().getBoundingClientRect();
		expect(box.left - mapBox.left).toBeLessThan(20);
		expect(mapBox.bottom - box.bottom).toBeLessThan(20);
	});

	describe("the distance button's menu (spec 12 §5)", () => {
		const button = () => page.getByRole('button', { name: 'Mõõda kaugust' });
		const menu = () => page.getByRole('menu', { name: 'Kauguse mõõtmine' });
		const row = (name: string) => page.getByRole('menuitemradio', { name });

		it('opens a menu of the two line tools, the checked one focused', async () => {
			const map = new MapState(noStands, noStands, nothingNear);
			await panel(map);
			await expect.element(button()).toHaveAttribute('aria-haspopup', 'menu');
			await expect.element(button()).toHaveAttribute('aria-expanded', 'false');
			await expect
				.element(button())
				.toHaveAttribute('title', 'Mõõda kaugust: sirgjoon või murdjoon');

			await button().click();
			await expect.element(button()).toHaveAttribute('aria-expanded', 'true');
			await expect.element(menu()).toBeVisible();
			await expect.element(row('Sirgjoon')).toHaveAttribute('aria-checked', 'true');
			await expect.element(row('Murdjoon')).toHaveAttribute('aria-checked', 'false');
			await expect.element(row('Sirgjoon')).toHaveTextContent('Kahe punkti vahel');
			await expect.element(row('Murdjoon')).toHaveTextContent('Mitme punkti kaudu');
			await expect.element(row('Sirgjoon')).toHaveFocus();
			expect(map.tool).toBe('select'); // opening chooses nothing
			// The green block is on the distance button as soon as the menu opens.
			const select = page.getByRole('button', { name: 'Vali' });
			await expect.element(button()).toHaveAttribute('aria-pressed', 'true');
			await expect.element(select).toHaveAttribute('aria-pressed', 'false');

			// Above the button: the tool bar is at the map's bottom.
			const menuBox = menu().element().getBoundingClientRect();
			expect(menuBox.bottom).toBeLessThanOrEqual(button().element().getBoundingClientRect().top);

			// Again: nothing changes, as for a chosen tool. The menu stays, its row focused.
			await button().click();
			await expect.element(menu()).toBeVisible();
			await expect.element(button()).toHaveAttribute('aria-expanded', 'true');
			await expect.element(button()).toHaveAttribute('aria-pressed', 'true');
			await expect.element(row('Sirgjoon')).toHaveFocus();
			expect(map.tool).toBe('select');

			// Closed without a pick (Escape): the tool unchanged, the block back.
			await userEvent.keyboard('{Escape}');
			await expect.element(menu()).not.toBeInTheDocument();
			await expect.element(button()).toHaveAttribute('aria-expanded', 'false');
			await expect.element(button()).toHaveAttribute('aria-pressed', 'false');
			await expect.element(select).toHaveAttribute('aria-pressed', 'true');
			expect(map.tool).toBe('select');
		});

		it('picks "Murdjoon": the tool on, the menu closed, the button focused, its icon changed', async () => {
			const map = new MapState(noStands, noStands, nothingNear);
			await panel(map);
			const ruler = button().element().innerHTML;

			await button().click();
			await row('Murdjoon').click();
			expect(map.tool).toBe('path');
			expect(map.lineTool).toBe('path');
			await expect.element(menu()).not.toBeInTheDocument();
			await expect.element(button()).toHaveFocus();
			await expect.element(button()).toHaveAttribute('aria-pressed', 'true');
			expect(button().element().innerHTML).not.toBe(ruler);
			await expect.element(page.getByText('Klõpsa kaardil joone esimest punkti.')).toBeVisible();

			// Remembered: checked and focused on reopening, also after the select tool.
			await page.getByRole('button', { name: 'Vali' }).click();
			expect(map.tool).toBe('select');
			expect(button().element().innerHTML).not.toBe(ruler);
			await button().click();
			await expect.element(row('Murdjoon')).toHaveAttribute('aria-checked', 'true');
			await expect.element(row('Murdjoon')).toHaveFocus();

			await row('Sirgjoon').click();
			expect(map.tool).toBe('measure');
			expect(button().element().innerHTML).toBe(ruler);
		});

		it('moves with the arrow keys, picks with Enter, closes with Tab', async () => {
			const map = new MapState(noStands, noStands, nothingNear);
			await panel(map);
			await button().click();
			await userEvent.keyboard('{ArrowDown}');
			await expect.element(row('Murdjoon')).toHaveFocus();
			await userEvent.keyboard('{ArrowDown}'); // round to the first
			await expect.element(row('Sirgjoon')).toHaveFocus();
			await userEvent.keyboard('{ArrowUp}');
			await expect.element(row('Murdjoon')).toHaveFocus();
			await userEvent.keyboard('{Enter}');
			expect(map.tool).toBe('path');
			await expect.element(menu()).not.toBeInTheDocument();
			await expect.element(button()).toHaveFocus();

			await userEvent.keyboard('{Enter}'); // the focused button: opens it again
			await expect.element(menu()).toBeVisible();
			await userEvent.keyboard('{ArrowUp}');
			await userEvent.keyboard(' ');
			expect(map.tool).toBe('measure');

			await button().click();
			await userEvent.keyboard('{Tab}');
			await expect.element(menu()).not.toBeInTheDocument();
			await expect.element(page.getByRole('button', { name: 'Mõõda pindala' })).toHaveFocus();
			expect(map.tool).toBe('measure');
		});

		it('closes on Escape first, leaving the tool and the line being drawn', async () => {
			const map = new MapState(noStands, noStands, nothingNear);
			map.apply(event('parcel', 'ky:21401:001:0123', collection(square(26, 58, {}))));
			let closed = false;
			await panel(map, () => (closed = true));
			await pickLineTool('Murdjoon');
			map.addLinePoint([26, 58]);
			map.addLinePoint([26, 58.01]);

			await button().click();
			await userEvent.keyboard('{Escape}');
			await expect.element(menu()).not.toBeInTheDocument();
			await expect.element(button()).toHaveFocus();
			expect(map.tool).toBe('path');
			expect(map.linePoints).toHaveLength(2);
			expect(closed).toBe(false);

			await userEvent.keyboard('{Escape}'); // then the line being drawn
			expect(map.linePoints).toEqual([]);
			expect(closed).toBe(false);
		});

		it('closes on a click outside it', async () => {
			const map = new MapState(noStands, noStands, nothingNear);
			await panel(map);
			await button().click();
			await expect.element(menu()).toBeVisible();
			const area = page.getByRole('region', { name: 'Kaart' });
			const { width, height } = area.element().getBoundingClientRect();
			await area.click({ position: { x: width / 2, y: height / 2 } });
			await expect.element(menu()).not.toBeInTheDocument();
			expect(map.tool).toBe('select');
		});

		it.each([
			['Vali', 'Mõõda pindala'],
			['Mõõda pindala', 'Vali']
		] as const)(
			'with the menu open, from %s to %s: the block goes straight there, not back first',
			async (from, to) => {
				const map = new MapState(noStands, noStands, nothingNear);
				await panel(map);
				const start = page.getByRole('button', { name: from });
				await start.click();
				await button().click();
				await expect.element(start).toHaveAttribute('aria-pressed', 'false');

				// Every time the start button is pressed again on the way.
				let pressedAgain = 0;
				const observer = new MutationObserver(() => {
					if (start.element().getAttribute('aria-pressed') === 'true') pressedAgain++;
				});
				observer.observe(start.element(), { attributeFilter: ['aria-pressed'] });
				await page.getByRole('button', { name: to }).click();
				await expect
					.element(page.getByRole('button', { name: to }))
					.toHaveAttribute('aria-pressed', 'true');
				observer.disconnect();
				expect(pressedAgain).toBe(0);
				await expect.element(menu()).not.toBeInTheDocument();
				expect(map.tool).toBe(to === 'Vali' ? 'select' : 'area');
			}
		);

		it('presses the distance button while either line tool is on', async () => {
			const map = new MapState(noStands, noStands, nothingNear);
			await panel(map);
			const select = page.getByRole('button', { name: 'Vali' });
			for (const tool of ['measure', 'path'] as const) {
				map.chooseLineTool(tool);
				await expect.element(button()).toHaveAttribute('aria-pressed', 'true');
				await expect.element(select).toHaveAttribute('aria-pressed', 'false');
			}
			map.setTool('area');
			await expect.element(button()).toHaveAttribute('aria-pressed', 'false');
		});
	});

	/** Clicks the map at `x`, `y` and waits until `done` holds (a single click waits a bit). */
	async function clickMap(x: number, y: number, done: () => boolean) {
		await page.getByRole('region', { name: 'Kaart' }).click({ position: { x, y } });
		await expect.poll(done).toBe(true);
	}

	it('draws an area, closes it on the first point and shows it in m², ha and km²', async () => {
		const map = new MapState(noStands, noStands, nothingNear);
		map.apply(event('parcel', 'ky:21401:001:0123', collection(square(26, 58, {}))));
		await panel(map);

		const area = page.getByRole('button', { name: 'Mõõda pindala' });
		await area.click();
		await expect.element(area).toHaveAttribute('aria-pressed', 'true');
		await expect.element(page.getByText('Klõpsa kaardil ala esimest punkti.')).toBeVisible();

		const { width, height } = page
			.getByRole('region', { name: 'Kaart' })
			.element()
			.getBoundingClientRect();
		const [x, y] = [width * 0.6, height - 170];
		await clickMap(x - 60, y + 60, () => map.areaPoints.length === 1);
		await clickMap(x + 60, y + 60, () => map.areaPoints.length === 2);
		await expect.element(page.getByText('Klõpsa järgmist punkti.')).toBeVisible();
		await clickMap(x, y - 60, () => map.areaPoints.length === 3);
		await expect
			.element(page.getByText('Klõpsa järgmist punkti või lõpeta ala esimesel punktil.'))
			.toBeVisible();
		// A few pixels off the first point still closes the area.
		await clickMap(x - 57, y + 62, () => map.areas.length === 1);
		expect(map.areaPoints).toEqual([]);
		expect(map.areas[0].points).toHaveLength(3);

		const rows = page.getByRole('list', { name: 'Pindalad' }).getByRole('listitem');
		await expect.element(rows.nth(0)).toHaveTextContent(/^[\d\s]+ m²\s*✕$/);
		const units = page.getByRole('group', { name: 'Mõõtühik' });
		await units.getByRole('button', { name: 'ha' }).click();
		await expect.element(rows.nth(0)).toHaveTextContent(/^\d+,\d\d ha\s*✕$/);
		await units.getByRole('button', { name: 'km' }).click();
		await expect.element(rows.nth(0)).toHaveTextContent(/^\d+,\d\d km²\s*✕$/);

		await page.getByRole('button', { name: 'Eemalda pindala' }).click();
		expect(map.areas).toEqual([]);
	});

	it('refuses a point whose side would cross another and says why', async () => {
		const map = new MapState(noStands, noStands, nothingNear);
		map.apply(event('parcel', 'ky:21401:001:0123', collection(square(26, 58, {}))));
		await panel(map);
		await page.getByRole('button', { name: 'Mõõda pindala' }).click();

		const { width, height } = page
			.getByRole('region', { name: 'Kaart' })
			.element()
			.getBoundingClientRect();
		const [x, y] = [width * 0.6, height - 170];
		await clickMap(x - 60, y - 60, () => map.areaPoints.length === 1);
		await clickMap(x + 60, y + 60, () => map.areaPoints.length === 2);
		await clickMap(x + 60, y - 60, () => map.areaPoints.length === 3);
		// Back across the first side: a figure 8.
		await page.getByRole('region', { name: 'Kaart' }).click({ position: { x: x - 60, y: y + 60 } });
		await expect.element(page.getByText('Ala küljed ei tohi ristuda.')).toBeVisible();
		expect(map.areaPoints).toHaveLength(3);
	});

	it('takes back points and cancels the area with the buttons and the keys', async () => {
		const map = new MapState(noStands, noStands, nothingNear);
		map.apply(event('parcel', 'ky:21401:001:0123', collection(square(26, 58, {}))));
		let closed = false;
		await panel(map, () => (closed = true));
		map.setTool('area');
		for (const p of [
			[26, 58],
			[26.01, 58],
			[26.01, 58.01],
			[26, 58.01]
		] as [number, number][]) {
			map.addAreaPoint(p);
		}

		await page.getByRole('button', { name: 'Võta tagasi' }).click();
		expect(map.areaPoints).toHaveLength(3);
		await userEvent.keyboard('{Backspace}');
		expect(map.areaPoints).toHaveLength(2);

		// Backspace in a text field (the chat input next to the map) is for the text.
		const input = document.createElement('input');
		document.body.append(input);
		input.focus();
		await userEvent.keyboard('{Backspace}');
		expect(map.areaPoints).toHaveLength(2);
		input.remove();

		await page.getByRole('button', { name: 'Katkesta' }).click();
		expect(map.areaPoints).toEqual([]);
		expect(page.getByRole('button', { name: 'Võta tagasi' }).elements()).toHaveLength(0);

		map.addAreaPoint([26, 58]);
		await userEvent.keyboard('{Escape}');
		expect(map.areaPoints).toEqual([]);
		expect(closed).toBe(false);
	});

	it('moves a corner by dragging it, and puts it back when the sides would cross', async () => {
		const map = new MapState(noStands, noStands, nothingNear);
		map.apply(event('parcel', 'ky:21401:001:0123', collection(square(26, 58, {}))));
		await panel(map);
		await page.getByRole('button', { name: 'Mõõda pindala' }).click();

		const region = page.getByRole('region', { name: 'Kaart' });
		const { width, height } = region.element().getBoundingClientRect();
		const [x, y] = [width * 0.6, height - 170];
		const corners = [
			[x - 60, y + 60],
			[x + 60, y + 60],
			[x + 60, y - 60],
			[x - 60, y - 60]
		];
		for (const [i, [cx, cy]] of corners.entries()) {
			await clickMap(cx, cy, () => map.areaPoints.length === i + 1);
		}
		await clickMap(x - 60, y + 60, () => map.areas.length === 1);
		const [before] = map.areas;

		// Over a corner: the open hand; off it, the crosshair of the area tool.
		await region.hover({ position: { x: x + 60, y: y - 60 } });
		await expect.poll(() => region.element().style.cursor).toBe('grab');
		await region.hover({ position: { x, y } });
		await expect.poll(() => region.element().style.cursor).toBe('crosshair');

		// Out to the top right: a bigger area, the other corners stay.
		await userEvent.dragAndDrop(region, region, {
			sourcePosition: { x: x + 60, y: y - 60 },
			targetPosition: { x: x + 100, y: y - 100 }
		});
		await expect.poll(() => map.areas[0].squareMeters).toBeGreaterThan(before.squareMeters);
		expect(map.areas[0].points[0]).toEqual(before.points[0]);
		expect(map.areas[0].points[2]).not.toEqual(before.points[2]);
		expect(map.areaPoints).toEqual([]); // the drag added no point

		// The first corner right of the east side: the sides would cross, so it goes back.
		const moved = map.areas[0];
		const drops: boolean[] = [];
		const endDrag = map.endDrag.bind(map);
		map.endDrag = () => {
			drops.push(endDrag());
			return drops.at(-1)!;
		};
		await userEvent.dragAndDrop(region, region, {
			sourcePosition: { x: x - 60, y: y + 60 },
			targetPosition: { x: x + 120, y }
		});
		await expect.poll(() => drops).toEqual([false]);
		expect(map.areas[0]).toEqual(moved);
	});

	/** The outlines of a rectangle west, south, east, north, as the panel reads them. */
	function rectangle(owner: OutlineOwner, w: number, s: number, e: number, n: number) {
		const corners = [
			[w, s],
			[e, s],
			[e, n],
			[w, n],
			[w, s]
		].map((corner) => fromLonLat(corner));
		return outlinesOf(owner, { type: 'Polygon', coordinates: [corners] });
	}

	/** The positions of `point` on `outlines`, as the panel's snapping gives them. */
	function at(point: LonLat, outlines: Outline[]) {
		return snap(fromLonLat(point), outlines, 1)?.on ?? [];
	}

	/** `formatArea` with plain spaces, as the text content is compared. */
	function shownArea(squareMeters: number) {
		return formatArea(squareMeters, 'm').replace(/\s/g, ' ');
	}

	it('shows both sides to choose from, "Piir:" only with several outlines, and picks one', async () => {
		const map = new MapState(noStands, noStands, nothingNear);
		map.apply(event('parcel', UNIT, collection(square(26, 58, {}))));
		await panel(map);
		map.setTool('area');
		const id = UNIT.slice(3);
		const stand = rectangle({ kind: 'stand', cadastralId: id, stand: '1' }, 26, 58, 26.001, 58.002);
		const unit = rectangle({ kind: 'unit', cadastralId: id }, 26, 58, 26.002, 58.002);
		const both = [...unit, ...stand];
		const S: LonLat = [26.0005, 58];
		const N: LonLat = [26.0005, 58.002];

		map.addAreaPoint(S, at(S, stand));
		await expect
			.element(
				page.getByText('Klõpsa järgmist punkti. Lõpeta samal piiril, et sulgeda ala piiri mööda.')
			)
			.toBeVisible();
		map.addAreaPoint(N, at(N, stand), stand);
		await expect.element(page.getByText('Vali, kumb pool jääb alaks.')).toBeVisible();
		const [larger, smaller] = map.areaChoice!.chosen.sides;
		const first = page.getByRole('button', { name: /^Pool 1 · / });
		const second = page.getByRole('button', { name: /^Pool 2 · / });
		await expect.element(first).toHaveTextContent(`Pool 1 · ${shownArea(larger.squareMeters)}`);
		await expect.element(second).toHaveTextContent(`Pool 2 · ${shownArea(smaller.squareMeters)}`);
		const outline = page.getByRole('combobox', { name: 'Piir:' });
		expect(outline.elements()).toHaveLength(0);

		// Back to drawing with the end as a corner, and back again without it.
		await page.getByRole('button', { name: 'Jätka' }).click();
		expect(map.areaPoints).toEqual([S, N]);
		await expect.element(first).not.toBeInTheDocument();
		await page.getByRole('button', { name: 'Võta tagasi' }).click();
		expect(map.areaPoints).toEqual([S]);

		// Ended on the stand and the unit: the smallest first, the other one by the switch.
		await page.getByRole('button', { name: 'Katkesta' }).click();
		map.addAreaPoint(S, at(S, both));
		map.addAreaPoint(N, at(N, both), both);
		await expect.element(outline).toHaveValue(stand[0].key);
		await outline.selectOptions(unit[0].key);
		expect(map.areaChoice!.chosen.key).toBe(unit[0].key);
		const sides = map.areaChoice!.chosen.sides;
		await expect.element(first).toHaveTextContent(`Pool 1 · ${shownArea(sides[0].squareMeters)}`);

		await second.click();
		expect(map.areas).toHaveLength(1);
		expect(map.areas[0].squareMeters).toBeCloseTo(sides[1].squareMeters, 6);
		await expect.element(page.getByText('Vali, kumb pool jääb alaks.')).not.toBeInTheDocument();
		const row = page.getByRole('list', { name: 'Pindalad' }).getByRole('listitem').nth(0);
		await expect.element(row).toHaveAttribute('title', `Suletud piiri mööda: katastriüksus ${id}`);
	});

	/**
	 * Where `point` is on the map region (CSS pixels), once the panel has zoomed to the
	 * extent west, south, east, north: as `view.fit` does it, 40 px padding, at most zoom 17.
	 */
	function pixelOf(point: LonLat, [w, s, e, n]: number[]): [number, number] {
		const { width, height } = page
			.getByRole('region', { name: 'Kaart' })
			.element()
			.getBoundingClientRect();
		const [x0, y0] = fromLonLat([w, s]);
		const [x1, y1] = fromLonLat([e, n]);
		const zoom17 = (2 * Math.PI * 6378137) / 256 / 2 ** 17;
		const resolution = Math.max((x1 - x0) / (width - 80), (y1 - y0) / (height - 80), zoom17);
		const [x, y] = fromLonLat(point);
		return [
			width / 2 + (x - (x0 + x1) / 2) / resolution,
			height / 2 - (y - (y0 + y1) / 2) / resolution
		];
	}

	describe('notes (spec 14)', () => {
		/** The unit's square: the panel zooms to it on opening. */
		const EXTENT = [26, 58, 26.002, 58.002];
		// In the lower half of the unit: below the control box, apart on the screen.
		const P: LonLat = [26.0006, 58.0004];
		const Q: LonLat = [26.0014, 58.0004];
		const R: LonLat = [26.001, 58.0011];
		// Noon UTC: the same day in any time zone.
		const CREATED = '2026-11-24T12:00:00.000Z';
		const EDITED = '2026-11-25T12:00:00.000Z';

		const region = () => page.getByRole('region', { name: 'Kaart' });
		const noteButton = () => page.getByRole('button', { name: 'Lisa märge' });
		const notePopup = () => page.getByRole('dialog', { name: 'Märge', exact: true });

		/** A map of the unit with these notes, restored as from a saved chat. */
		function withNotes(...notes: Omit<MapNote, 'id'>[]) {
			const map = new MapState(noStands, noStands, nothingNear);
			map.apply(event('parcel', UNIT, collection(square(26, 58, {}))));
			const saved = toSaved(
				UNIT,
				[],
				[],
				notes.map((note, id) => ({ id, ...note }))
			);
			map.restoreMeasurements(JSON.parse(JSON.stringify(saved)));
			return map;
		}

		/** Where a note's marker is grabbed and clicked: on the pin's head, above its tip. */
		function onMarker(point: LonLat) {
			const [x, y] = pixelOf(point, EXTENT);
			return { x, y: y - 22 };
		}

		const cursor = () => region().element().style.cursor;
		const noteBox = (name: 'Uus märge' | 'Muuda märget' = 'Uus märge') =>
			page.getByRole('dialog', { name });
		const noteField = () => page.getByRole('textbox', { name: 'Märke tekst' });
		const saveButton = () => page.getByRole('button', { name: 'Salvesta' });
		const backdrop = () => page.getByTestId('note-backdrop');

		/** The note tool, then a click at `point`: the draft is placed and its box is open. */
		async function placeDraft(point: LonLat = R) {
			await noteButton().click();
			const [x, y] = pixelOf(point, EXTENT);
			await region().click({ position: { x, y } });
			await expect.element(noteBox()).toBeVisible();
		}

		/** A click on the dim layer at the page point `[x, y]` (by default near its corner). */
		async function clickBackdrop(at?: [number, number]) {
			const { left, top } = backdrop().element().getBoundingClientRect();
			const position = at ? { x: at[0] - left, y: at[1] - top } : { x: 8, y: 8 };
			await backdrop().click({ position });
		}
		const outwaitDoubleClick = () => new Promise((resolve) => setTimeout(resolve, 300));

		it('has a note button that places a draft with a click, then is back to "Vali"', async () => {
			const map = withNotes();
			await panel(map);
			await expect
				.element(noteButton())
				.toHaveAttribute('title', 'Lisa märge: klõpsa kaardil kohta');
			await noteButton().click();
			await expect.element(noteButton()).toHaveAttribute('aria-pressed', 'true');
			await expect
				.element(page.getByText('Klõpsa kaardil kohta, kuhu märge lisada.'))
				.toBeVisible();
			expect(page.getByRole('checkbox', { name: 'Haaku piiridele' }).elements()).toHaveLength(0);

			const [x, y] = pixelOf(P, EXTENT);
			await region().hover({ position: { x, y } });
			await expect.poll(cursor).toBe('crosshair');
			await region().click({ position: { x, y } });
			await expect.poll(() => map.draftNote).not.toBeNull();
			expect(map.draftNote![0]).toBeCloseTo(P[0], 4);
			expect(map.draftNote![1]).toBeCloseTo(P[1], 4);
			await expect.element(noteButton()).toHaveAttribute('aria-pressed', 'false');
			await expect
				.element(page.getByRole('button', { name: 'Vali' }))
				.toHaveAttribute('aria-pressed', 'true');
			expect(map.notes).toEqual([]);
		});

		it('says when the notes are full, and places none then', async () => {
			const notes = Array.from({ length: MAX_NOTES }, (_, i) => ({
				point: P,
				text: `${i}`,
				created: CREATED,
				edited: null
			}));
			const map = withNotes(...notes);
			await panel(map);
			await noteButton().click();
			await expect
				.element(page.getByText('Kõige rohkem 50 märget. Uue jaoks kustuta mõni.'))
				.toBeVisible();
			const [x, y] = pixelOf(Q, EXTENT);
			await region().hover({ position: { x, y } });
			await expect.poll(cursor).toBe('');
			map.removeNote(map.notes[0].id);
			await expect
				.element(page.getByText('Klõpsa kaardil kohta, kuhu märge lisada.'))
				.toBeVisible();
		});

		it('draws a marker per note and for the draft; a note is grabbed in any tool, the draft not', async () => {
			const map = withNotes(
				{ point: P, text: 'üks', created: CREATED, edited: EDITED },
				{ point: Q, text: 'kaks', created: CREATED, edited: null }
			);
			map.placeNote(R);
			await panel(map);

			for (const point of [P, Q]) {
				await region().hover({ position: onMarker(point) });
				await expect.poll(cursor).toBe('grab');
			}
			await region().hover({ position: onMarker(R) });
			await expect.poll(cursor).toBe('');
			map.cancelDraftNote();

			// Dragged in the area tool: moved, its dates kept, no corner placed.
			await page.getByRole('button', { name: 'Mõõda pindala' }).click();
			const [before] = map.notes;
			const { x, y } = onMarker(P);
			await userEvent.dragAndDrop(region(), region(), {
				sourcePosition: { x, y },
				targetPosition: { x: x + 30, y: y + 20 }
			});
			// The tip keeps its distance to the pointer: 30 px right and 20 px down.
			const [tipX, tipY] = pixelOf(P, EXTENT);
			await expect.poll(() => map.notes[0].point[0]).toBeGreaterThan(P[0]);
			const [movedX, movedY] = pixelOf(map.notes[0].point, EXTENT);
			expect(movedX - tipX).toBeCloseTo(30, -0.5);
			expect(movedY - tipY).toBeCloseTo(20, -0.5);
			expect(map.notes[0]).toEqual({ ...before, point: map.notes[0].point });
			expect(map.areaPoints).toEqual([]);
			expect(map.tool).toBe('area');
		});

		it('opens the popup of a clicked marker with the text and the date, in any tool', async () => {
			const map = withNotes(
				{
					point: P,
					text: 'tormimurd, ~20 puud\nkevadel koristada',
					created: CREATED,
					edited: null
				},
				{ point: Q, text: 'kraav', created: CREATED, edited: EDITED }
			);
			await panel(map);
			await region().click({ position: onMarker(P) });
			await expect.element(notePopup()).toBeVisible();
			const text = notePopup().getByText('tormimurd, ~20 puud', { exact: false });
			await expect.element(text).toHaveClass(/whitespace-pre-wrap/);
			// As written: the line break kept, nothing around it.
			expect(text.element().textContent).toBe('tormimurd, ~20 puud\nkevadel koristada');
			await expect.element(notePopup().getByText('24.11.2026', { exact: true })).toBeVisible();

			// In the area tool too, and a click places no corner.
			map.setTool('area');
			await region().click({ position: onMarker(Q) });
			await expect.element(notePopup().getByText('24.11.2026 · muudetud 25.11.2026')).toBeVisible();
			await expect.element(notePopup()).toHaveTextContent(/kraav/);
			expect(map.areaPoints).toEqual([]);

			await userEvent.keyboard('{Escape}');
			await expect.element(notePopup()).not.toBeInTheDocument();
		});

		it('"Kustuta" removes the note at once and closes the popup; "Muuda" opens the box', async () => {
			const map = withNotes(
				{ point: P, text: 'üks', created: CREATED, edited: null },
				{ point: Q, text: 'kaks', created: CREATED, edited: null }
			);
			await panel(map);
			await region().click({ position: onMarker(P) });
			await notePopup().getByRole('button', { name: 'Kustuta' }).click();
			await expect.element(notePopup()).not.toBeInTheDocument();
			expect(map.notes.map(({ text }) => text)).toEqual(['kaks']);

			// OpenLayers counts the press on "Kustuta" too: a map click within 250 ms of it would
			// be a double click.
			await outwaitDoubleClick();
			await region().click({ position: onMarker(Q) });
			await notePopup().getByRole('button', { name: 'Muuda' }).click();
			await expect.element(notePopup()).not.toBeInTheDocument();
			await expect.element(noteBox('Muuda märget')).toBeVisible();
			expect(map.notes).toHaveLength(1);
		});

		it('a click on a stand while a note popup is open opens the stand popup instead', async () => {
			const composition = {
				cadastral_id: '21401:001:0123',
				stand: '7',
				area_ha: 0.58,
				mean_age: 60,
				inventory_date: '2020-05-01',
				storeys: []
			};
			vi.stubGlobal('fetch', fakeFetch(json(200, composition)).fetchFn);
			try {
				const map = withNotes({ point: P, text: 'üks', created: CREATED, edited: null });
				map.apply(event('stands', UNIT, collection(square(26, 58, { stand: '7' }))));
				await panel(map);
				await region().click({ position: onMarker(P) });
				await expect.element(notePopup()).toBeVisible();

				const [x, y] = pixelOf(Q, EXTENT);
				await region().click({ position: { x, y } });
				await expect.element(page.getByRole('dialog', { name: 'Eraldis 7' })).toBeVisible();
				expect(notePopup().elements()).toHaveLength(0);
			} finally {
				vi.unstubAllGlobals();
			}
		});

		it('a scope switch closes the popup and drops the notes', async () => {
			const map = withNotes({ point: P, text: 'üks', created: CREATED, edited: null });
			await panel(map);
			await region().click({ position: onMarker(P) });
			await expect.element(notePopup()).toBeVisible();
			map.apply(event('parcel', 'ky:10501:001:0003', collection(square(27, 59, {}))));
			await expect.element(notePopup()).not.toBeInTheDocument();
			expect(map.notes).toEqual([]);
		});

		it('placing a note opens the box: "Uus märge", the text box focused, "Salvesta" off while blank', async () => {
			const map = withNotes();
			await panel(map);
			await placeDraft();
			await expect.element(noteBox()).toHaveAttribute('aria-modal', 'true');
			await expect.element(noteField()).toHaveFocus();
			await expect.element(noteField()).toHaveValue('');
			await expect.element(noteField()).toHaveAttribute('maxlength', '500');
			await expect.element(saveButton()).toBeDisabled();
			await noteField().fill('   \n ');
			await expect.element(saveButton()).toBeDisabled();

			// The counter shows near the limit only.
			await noteField().fill('x'.repeat(400));
			expect(page.getByText('/ 500').elements()).toHaveLength(0);
			await noteField().fill('x'.repeat(401));
			await expect.element(page.getByText('401 / 500')).toBeVisible();
			await expect.element(saveButton()).toBeEnabled();
			expect(map.notes).toEqual([]);
		});

		it('"Salvesta" adds the note and opens its popup; Ctrl+Enter saves, plain Enter breaks the line', async () => {
			const map = withNotes();
			await panel(map);
			await placeDraft(P);
			await noteField().fill('  tormimurd  ');
			await saveButton().click();
			await expect.element(noteBox()).not.toBeInTheDocument();
			expect(map.draftNote).toBeNull();
			expect(map.notes.map(({ text }) => text)).toEqual(['tormimurd']);
			await expect.element(notePopup()).toHaveTextContent(/tormimurd/);
			await expect
				.element(notePopup().getByText(noteDate(map.notes[0]), { exact: true }))
				.toBeVisible();
			await expect.element(region()).toHaveFocus();

			await placeDraft(Q);
			await userEvent.keyboard('rida 1{Enter}rida 2');
			await expect.element(noteBox()).toBeVisible(); // Enter is a line break
			await userEvent.keyboard('{Control>}{Enter}{/Control}');
			await expect.element(noteBox()).not.toBeInTheDocument();
			expect(map.notes.map(({ text }) => text)).toEqual(['tormimurd', 'rida 1\nrida 2']);
			const text = notePopup().getByText('rida 1', { exact: false });
			expect(text.element().textContent).toBe('rida 1\nrida 2');
		});

		it('Escape and "Loobu" drop the draft', async () => {
			const map = withNotes();
			await panel(map);
			await placeDraft();
			await noteField().fill('kraav');
			await userEvent.keyboard('{Escape}');
			await expect.element(noteBox()).not.toBeInTheDocument();
			expect(map.draftNote).toBeNull();
			expect(map.notes).toEqual([]);
			expect(notePopup().elements()).toHaveLength(0);
			await expect.element(region()).toHaveFocus();

			await placeDraft();
			await noteField().fill('kraav');
			await page.getByRole('button', { name: 'Loobu' }).click();
			await expect.element(noteBox()).not.toBeInTheDocument();
			expect(map.draftNote).toBeNull();
			expect(map.notes).toEqual([]);
		});

		it('a click on the dim layer saves a written draft and drops a blank one', async () => {
			const map = withNotes();
			await panel(map);
			await placeDraft();
			await clickBackdrop();
			await expect.element(noteBox()).not.toBeInTheDocument();
			expect(map.draftNote).toBeNull();
			expect(map.notes).toEqual([]);

			await placeDraft();
			await noteField().fill('kraav kinni');
			// A press in the box that ends on the dim layer (selecting text) isn't a click on it.
			await userEvent.dragAndDrop(noteField(), backdrop(), {
				sourcePosition: { x: 4, y: 4 },
				targetPosition: { x: 8, y: 8 }
			});
			expect(map.draftNote).not.toBeNull();
			await expect.element(noteBox()).toBeVisible();

			await clickBackdrop();
			await expect.element(noteBox()).not.toBeInTheDocument();
			expect(map.notes.map(({ text }) => text)).toEqual(['kraav kinni']);
			await expect.element(notePopup()).toHaveTextContent(/kraav kinni/);
		});

		it('"Muuda" opens the box with the text; Escape keeps it, "Salvesta" changes it', async () => {
			const map = withNotes({ point: P, text: 'tormimurd', created: CREATED, edited: null });
			await panel(map);
			await region().click({ position: onMarker(P) });
			await notePopup().getByRole('button', { name: 'Muuda' }).click();
			await expect.element(noteBox('Muuda märget')).toBeVisible();
			await expect.element(noteField()).toHaveValue('tormimurd');
			await expect.element(noteField()).toHaveFocus();
			// The cursor after the text: typing adds to it.
			await userEvent.keyboard(', ~20 puud');
			await expect.element(noteField()).toHaveValue('tormimurd, ~20 puud');

			// Escape: the old text, its popup open again.
			await userEvent.keyboard('{Escape}');
			await expect.element(noteBox('Muuda märget')).not.toBeInTheDocument();
			expect(map.notes[0].text).toBe('tormimurd');
			await expect.element(notePopup().getByText('24.11.2026', { exact: true })).toBeVisible();

			await notePopup().getByRole('button', { name: 'Muuda' }).click();
			await noteField().fill('tormimurd, ~20 puud');
			await saveButton().click();
			await expect.element(noteBox('Muuda märget')).not.toBeInTheDocument();
			expect(map.notes[0].text).toBe('tormimurd, ~20 puud');
			await expect.element(notePopup()).toHaveTextContent(/~20 puud/);
			await expect.element(notePopup().getByText(/muudetud/)).toBeVisible();

			// The dim layer with the text unchanged: nothing saved, the popup again.
			const edited = map.notes[0].edited;
			await notePopup().getByRole('button', { name: 'Muuda' }).click();
			await clickBackdrop();
			await expect.element(notePopup()).toBeVisible();
			expect(map.notes[0].edited).toBe(edited);
		});

		it('while the box is open, the dim layer covers the tool bar and the other controls', async () => {
			const map = withNotes();
			await panel(map);
			await placeDraft();
			const centre = (name: string): [number, number] => {
				const { left, top, width, height } = page
					.getByRole('button', { name, exact: true })
					.element()
					.getBoundingClientRect();
				return [left + width / 2, top + height / 2];
			};
			for (const name of ['Vali', 'Mõõda pindala', 'Lisa märge', 'Suurenda']) {
				const hit = document.elementFromPoint(...centre(name));
				expect(hit !== null && backdrop().element().contains(hit), name).toBe(true);
			}
			const basemap = page.getByRole('group', { name: 'Aluskaart' }).element();
			const { left, top } = basemap.getBoundingClientRect();
			const hit = document.elementFromPoint(left + 10, top + 10);
			expect(hit !== null && backdrop().element().contains(hit)).toBe(true);

			// A click where "Mõõda pindala" is lands on the dim layer: the draft (blank) is
			// dropped and the tool stays "Vali".
			await clickBackdrop(centre('Mõõda pindala'));
			await expect.element(noteBox()).not.toBeInTheDocument();
			expect(map.tool).toBe('select');
			expect(map.draftNote).toBeNull();
		});

		it('Tab stays in the box: from "Loobu" back to the text box, Shift+Tab the other way', async () => {
			const map = withNotes();
			await panel(map);
			await placeDraft();
			const cancel = page.getByRole('button', { name: 'Loobu' });
			// Blank: "Salvesta" is disabled and skipped.
			await userEvent.tab();
			await expect.element(cancel).toHaveFocus();
			await userEvent.tab();
			await expect.element(noteField()).toHaveFocus();
			await userEvent.tab({ shift: true });
			await expect.element(cancel).toHaveFocus();

			await noteField().fill('kraav');
			noteField().element().focus();
			await userEvent.tab();
			await expect.element(saveButton()).toHaveFocus();
			await userEvent.tab();
			await expect.element(cancel).toHaveFocus();
			await userEvent.tab();
			await expect.element(noteField()).toHaveFocus();
		});

		it('a scope switch while the box is open closes it and drops the draft', async () => {
			const map = withNotes();
			await panel(map);
			await placeDraft();
			await noteField().fill('kraav');
			map.apply(event('parcel', 'ky:10501:001:0003', collection(square(27, 59, {}))));
			await expect.element(noteBox()).not.toBeInTheDocument();
			expect(map.draftNote).toBeNull();
			expect(map.notes).toEqual([]);
		});
	});

	it('ends a clicked line on the outline and picks the side clicked inside', async () => {
		const map = new MapState(noStands, noStands, nothingNear);
		map.apply(event('parcel', UNIT, collection(square(26, 58, {}))));
		await panel(map);
		await page.getByRole('button', { name: 'Mõõda pindala' }).click();
		const extent = [26, 58, 26.002, 58.002];

		// A cut off the south-east corner, from a few pixels off the south and east edges.
		const [sx, sy] = pixelOf([26.0015, 58], extent);
		await clickMap(sx, sy + 4, () => map.areaPoints.length === 1);
		expect(map.areaStartOn).not.toEqual([]);
		const [ex, ey] = pixelOf([26.002, 58.0005], extent);
		await clickMap(ex - 4, ey, () => map.areaChoice !== null);
		const [, small] = map.areaChoice!.chosen.sides;

		// Outside both sides: nothing. Inside the small one: that one.
		const [ox, oy] = pixelOf([26.0025, 58.003], extent);
		await page.getByRole('region', { name: 'Kaart' }).click({ position: { x: ox, y: oy } });
		// Past the double-click wait, so the click is a single one (and not a zoom with the next).
		await new Promise((resolve) => setTimeout(resolve, 500));
		expect(map.areas).toEqual([]);
		expect(map.areaChoice).not.toBeNull();
		const [ix, iy] = pixelOf([26.00185, 58.00015], extent);
		await clickMap(ix, iy, () => map.areas.length === 1);
		expect(map.areas[0].squareMeters).toBeCloseTo(small.squareMeters, 6);
		expect(map.areas[0].border?.drawn).toBe(2);
	});

	it('refuses a line that crosses the outline it ends on, and says why', async () => {
		const map = new MapState(noStands, noStands, nothingNear);
		map.apply(event('parcel', UNIT, collection(square(26, 58, {}))));
		await panel(map);
		await page.getByRole('button', { name: 'Mõõda pindala' }).click();
		const extent = [26, 58, 26.002, 58.002];

		// From the south edge out through the east edge, then back onto it.
		const [sx, sy] = pixelOf([26.001, 58], extent);
		await clickMap(sx, sy, () => map.areaPoints.length === 1);
		const [ox, oy] = pixelOf([26.0025, 58.0005], extent);
		await clickMap(ox, oy, () => map.areaPoints.length === 2);
		const [ex, ey] = pixelOf([26.002, 58.0015], extent);
		await page.getByRole('region', { name: 'Kaart' }).click({ position: { x: ex, y: ey } });
		await expect.element(page.getByText('Joon ei tohi piiri ületada.')).toBeVisible();
		expect(map.areaPoints).toHaveLength(2);
		expect(map.areaChoice).toBeNull();
	});

	/** A map with one unit and the multi-point line tool on (the menu comes in T6). */
	async function pathPanel() {
		const map = new MapState(noStands, noStands, nothingNear);
		map.apply(event('parcel', 'ky:21401:001:0123', collection(square(26, 58, {}))));
		await panel(map);
		map.chooseLineTool('path');
		return map;
	}

	const P: LonLat[] = [
		[26, 58],
		[26, 58.01],
		[26.01, 58.01],
		[26.01, 58]
	];

	it('says what to do in the multi-point line tool, point by point', async () => {
		const map = await pathPanel();
		await expect.element(page.getByText('Klõpsa kaardil joone esimest punkti.')).toBeVisible();
		await expect.element(page.getByRole('button', { name: 'Lõpeta' })).not.toBeInTheDocument();

		map.addLinePoint(P[0]);
		await expect.element(page.getByText('Klõpsa järgmist punkti.', { exact: true })).toBeVisible();
		await expect.element(page.getByText(/^Kokku:\s*0 m$/)).toBeVisible();
		const finish = page.getByRole('button', { name: 'Lõpeta' });
		await expect.element(finish).toBeDisabled();
		await expect.element(finish).toHaveAttribute('title', 'Lõpeta joon (Enter)');

		map.addLinePoint(P[1]);
		await expect
			.element(page.getByText('Klõpsa järgmist punkti. Lõpeta viimasel punktil või Enteriga.'))
			.toBeVisible();
		await expect.element(page.getByText(/^Kokku:\s*111\d m$/)).toBeVisible(); // no grouping
		await expect.element(finish).toBeEnabled();
		await finish.click();
		expect(map.measurements.map((l) => l.points)).toEqual([[P[0], P[1]]]);
		await expect.element(page.getByText('Klõpsa kaardil joone esimest punkti.')).toBeVisible();
	});

	it('says when a line has its most points, and still finishes it', async () => {
		const map = await pathPanel();
		for (let i = 0; i <= MAX_LINE_POINTS; i++) map.addLinePoint([26 + i / 10_000, 58]);
		await expect.element(page.getByText('Kõige rohkem 100 punkti. Lõpeta joon.')).toBeVisible();
		await page.getByRole('button', { name: 'Lõpeta' }).click();
		expect(map.measurements[0].points).toHaveLength(MAX_LINE_POINTS);
	});

	it('says when the lines are full in the multi-point line tool', async () => {
		const map = await pathPanel();
		for (let i = 0; i < 5; i++) {
			map.addLinePoint(P[0]);
			map.addLinePoint(P[1]);
			map.finishLine();
		}
		await expect
			.element(page.getByText('Kõige rohkem 5 mõõtmist. Uue jaoks eemalda mõni.'))
			.toBeVisible();
		map.addLinePoint(P[2]);
		expect(map.linePoints).toEqual([]);
	});

	it('finishes a line with Enter and drops its last point with Backspace', async () => {
		const map = await pathPanel();
		for (const p of P) map.addLinePoint(p);
		// The panel focuses "Sulge kaart" on opening; the keys here go to the page.
		(document.activeElement as HTMLElement | null)?.blur();
		await userEvent.keyboard('{Backspace}');
		expect(map.linePoints).toEqual(P.slice(0, 3));
		await userEvent.keyboard('{Enter}');
		expect(map.linePoints).toEqual([]);
		expect(map.measurements.map((l) => l.points)).toEqual([P.slice(0, 3)]);

		// The finished line's row: its total, and a tooltip naming its segments.
		const row = page.getByRole('list', { name: 'Mõõtmised' }).getByRole('listitem').nth(0);
		await expect.element(row).toHaveAttribute('title', 'Murdjoon, 2 lõiku');
		await expect.element(row).toHaveTextContent(/^[\d\s]+ m\s*✕$/);
	});

	it('takes back and cancels with the buttons, and Enter on a button does not finish', async () => {
		const map = await pathPanel();
		for (const p of P.slice(0, 3)) map.addLinePoint(p);
		await page.getByRole('button', { name: 'Võta tagasi' }).click();
		expect(map.linePoints).toEqual(P.slice(0, 2));

		const cancel = page.getByRole('button', { name: 'Katkesta' });
		await expect.element(cancel).toHaveAttribute('title', 'Loobu joonest (Esc)');
		cancel.element().focus();
		await userEvent.keyboard('{Enter}'); // the button's own Enter: cancels, finishes nothing
		expect(map.linePoints).toEqual([]);
		expect(map.measurements).toEqual([]);

		map.addLinePoint(P[0]);
		map.addLinePoint(P[1]);
		await userEvent.keyboard('{Escape}');
		expect(map.linePoints).toEqual([]);
		expect(map.measurements).toEqual([]);
	});

	it('places points with clicks and finishes on the last one', async () => {
		const map = await pathPanel();
		const { width, height } = page
			.getByRole('region', { name: 'Kaart' })
			.element()
			.getBoundingClientRect();
		const [x, y] = [width * 0.6, height - 170];
		await clickMap(x - 60, y + 60, () => map.linePoints.length === 1);
		// On the only point: nothing, not a zero-length segment. Waits out a double click.
		await clickMap(x - 58, y + 61, () => map.linePoints.length === 1);
		await new Promise((resolve) => setTimeout(resolve, 400));
		expect(map.linePoints).toHaveLength(1);
		await clickMap(x + 60, y + 60, () => map.linePoints.length === 2);
		await clickMap(x, y - 60, () => map.linePoints.length === 3);
		expect(map.measurements).toEqual([]);
		// A few pixels off the last point finishes the line, with no point added.
		await clickMap(x + 2, y - 57, () => map.measurements.length === 1);
		expect(map.measurements[0].points).toHaveLength(3);
		expect(map.linePoints).toEqual([]);

		// After clicks on the map, Enter reaches the map (not a focused tool button).
		await new Promise((resolve) => setTimeout(resolve, 400));
		await clickMap(x - 60, y - 60, () => map.linePoints.length === 1);
		await clickMap(x + 60, y - 60, () => map.linePoints.length === 2);
		await userEvent.keyboard('{Enter}');
		expect(map.measurements).toHaveLength(2);
		expect(map.measurements[1].points).toHaveLength(2);
	});

	it('says when the areas are full', async () => {
		const map = new MapState(noStands, noStands, nothingNear);
		map.apply(event('parcel', 'ky:21401:001:0123', collection(square(26, 58, {}))));
		await panel(map);
		map.setTool('area');
		for (let i = 0; i < 3; i++) {
			for (const p of [
				[26, 58],
				[26.01, 58],
				[26.01, 58.01]
			] as [number, number][]) {
				map.addAreaPoint(p);
			}
			map.closeArea();
		}

		const rows = page.getByRole('list', { name: 'Pindalad' }).getByRole('listitem');
		await expect.element(rows.nth(2)).toHaveTextContent(/^3\s*[\d\s]+ m²\s*✕$/);
		await expect.element(page.getByText('Kõige rohkem 3 pindala.', { exact: false })).toBeVisible();
		await page.getByRole('button', { name: 'Eemalda kõik' }).click();
		expect(map.areas).toEqual([]);
	});

	it('says while the protection loads, and turns it on with a legend when it overlaps', async () => {
		const fake = pending();
		const map = new MapState(noStands, noStands, { ...nothingNear, unit: fake.fetchProtection });
		map.apply(event('parcel', UNIT, collection(square(26, 58, {}))));
		await panel(map);

		await expect.element(protectionBox()).toBeDisabled();
		await expect.element(page.getByText('Laen looduskaitset…')).toBeInTheDocument();

		fake.answers[0].resolve(
			protection(
				['protected_area', 'looduskaitseala', 'overlaps'],
				['strict_zone', 'sihtkaitsevöönd', 'overlaps'],
				['protected_area', 'maastikukaitseala', 'nearby'],
				['natura_birds', 'Natura 2000 linnuala', 'overlaps']
			)
		);
		await expect.element(protectionBox()).toBeChecked();
		await expect.element(protectionBox()).toBeEnabled();
		const rows = page.getByRole('list', { name: 'Looduskaitse' }).getByRole('listitem');
		await expect.element(rows.nth(2)).toBeVisible();
		expect(rows.elements().map((row) => row.textContent?.trim())).toEqual([
			'Sihtkaitsevöönd',
			'Kaitseala',
			'Natura 2000 linnuala'
		]);

		await protectionBox().click();
		expect(map.protectionVisible).toBe(false);
		await expect.element(page.getByRole('list', { name: 'Looduskaitse' })).not.toBeInTheDocument();
	});

	it("leaves a property's checkbox off with only nearby areas, and shows them on a tick", async () => {
		const fake = pending();
		const map = new MapState(noStands, noStands, {
			...nothingNear,
			property: fake.fetchProtection
		});
		const scope = 'kinnistu:149838';
		map.apply(
			event('parcel', scope, collection(square(26, 58, { cadastral_id: '28401:001:0640' })))
		);
		await panel(map);
		fake.answers[0].resolve(protection(['conservation_area', 'hoiuala', 'borders']));

		await expect.element(protectionBox()).toBeEnabled();
		await expect.element(protectionBox()).not.toBeChecked();
		await protectionBox().click();
		await expect.element(protectionBox()).toBeChecked();
		await expect
			.element(page.getByRole('list', { name: 'Looduskaitse' }))
			.toHaveTextContent('Hoiuala');
	});

	it('shows what is protected at a clicked point, only while the layer is on', async () => {
		const found = protection(
			['natura_habitats', 'Natura 2000 loodusala', 'overlaps'],
			['strict_zone', 'sihtkaitsevöönd', 'overlaps']
		);
		const map = new MapState(noStands, noStands, { ...nothingNear, unit: async () => found });
		map.apply(event('parcel', UNIT, collection(square(26, 58, {}))));
		await panel(map);
		await expect.element(protectionBox()).toBeChecked();

		// The middle of the unit, where both areas lie.
		const region = page.getByRole('region', { name: 'Kaart' });
		const { width, height } = region.element().getBoundingClientRect();
		await region.click({ position: { x: width / 2, y: height / 2 } });
		const dialog = page.getByRole('dialog', { name: 'Looduskaitse' });
		const rows = dialog.getByRole('listitem');
		await expect.element(rows.nth(1)).toBeVisible();
		expect(rows.elements().map((row) => row.querySelector('p')?.textContent)).toEqual([
			'Sihtkaitsevöönd: sihtkaitsevöönd 2',
			'Natura 2000 loodusala: Natura 2000 loodusala 1'
		]);
		await expect.element(rows.nth(0)).toHaveTextContent('katab 50 % katastriüksusest');

		await userEvent.keyboard('{Escape}');
		expect(dialog.elements()).toHaveLength(0);
		await protectionBox().click(); // off: a click there opens nothing
		await region.click({ position: { x: width / 2, y: height / 2 } });
		await new Promise((resolve) => setTimeout(resolve, 400)); // a single click waits a bit
		expect(dialog.elements()).toHaveLength(0);
	});

	it('says when nothing is near', async () => {
		const map = new MapState(noStands, noStands, nothingNear);
		map.apply(event('parcel', UNIT, collection(square(26, 58, {}))));
		await panel(map);

		await expect.element(page.getByText('Lähedal pole')).toBeVisible();
		await expect.element(protectionBox()).toBeDisabled();
		await expect.element(protectionBox()).not.toBeChecked();
	});

	it('says when loading failed, and a tick loads again', async () => {
		const fake = pending();
		const map = new MapState(noStands, noStands, { ...nothingNear, unit: fake.fetchProtection });
		map.apply(event('parcel', UNIT, collection(square(26, 58, {}))));
		await panel(map);
		fake.answers[0].reject(new Error('503'));

		await expect.element(page.getByText('Laadimine ebaõnnestus')).toBeVisible();
		await expect.element(protectionBox()).toBeEnabled();
		await protectionBox().click();
		await expect.element(page.getByText('Laen looduskaitset…')).toBeInTheDocument();
		expect(fake.answers).toHaveLength(2);

		fake.answers[1].resolve(protection(['key_habitat', 'vääriselupaik', 'nearby']));
		await expect.element(protectionBox()).toBeChecked();
		expect(page.getByText('Laadimine ebaõnnestus').elements()).toHaveLength(0);
	});

	describe('the "Metsateatised" checkbox (spec 13 §8.2)', () => {
		const notificationsBox = () => page.getByRole('checkbox', { name: /^Metsateatised/ });

		/** A notification fetcher the test answers by hand. */
		function pendingNotifications() {
			const answers: {
				resolve: (n: NotificationCollection) => void;
				reject: (e: Error) => void;
			}[] = [];
			const fetchNotifications = () =>
				new Promise<NotificationCollection>((resolve, reject) => answers.push({ resolve, reject }));
			return { answers, fetchNotifications };
		}

		/** Notifications around 26, 58 of these groups and areas. */
		function notifications(...found: [NotificationGroup, number][]): NotificationCollection {
			return collection(
				...found.map(([group, area_ha], i) =>
					square(26 + i * 0.0005, 58, {
						number: `5000124868${i}`,
						cadastral_id: '86301:004:0446',
						stand: String(i + 1),
						work_type: group,
						work_code: 'XX',
						group,
						area_ha,
						volume_m3: null,
						decided: '2026-10-13',
						valid_until: '2028-10-12'
					})
				)
			) as NotificationCollection;
		}

		it('sits between "Eraldised" and "Looduskaitse", and says while it loads', async () => {
			const fake = pendingNotifications();
			const map = new MapState(noStands, noStands, {
				...nothingNear,
				notifications: fake.fetchNotifications
			});
			map.apply(event('parcel', UNIT, collection(square(26, 58, {}))));
			await panel(map);

			const names = page
				.getByRole('checkbox')
				.elements()
				.map((box) => box.closest('label')?.textContent?.trim());
			expect(names.slice(-3)).toEqual(['Eraldised', 'Metsateatised', 'Looduskaitse']);
			await expect.element(notificationsBox()).toBeDisabled();
			await expect.element(page.getByText('Laen metsateatisi…')).toBeInTheDocument();
		});

		it('stays off when they arrive; a tick shows the legend, a second hides it', async () => {
			const fake = pendingNotifications();
			const map = new MapState(noStands, noStands, {
				...nothingNear,
				propertyNotifications: fake.fetchNotifications
			});
			const scope = 'kinnistu:855106';
			map.apply(
				event('parcel', scope, collection(square(26, 58, { cadastral_id: '86301:004:0446' })))
			);
			await panel(map);
			fake.answers[0].resolve(
				notifications(
					['tending', 2.77],
					['clear_cut', 0.58],
					['tending', 1.23],
					['regeneration', 0.29],
					['clear_cut', 0.84],
					['tending', 0.82]
				)
			);

			await expect.element(notificationsBox()).toBeEnabled();
			await expect.element(notificationsBox()).not.toBeChecked();
			const legend = page.getByRole('list', { name: 'Metsateatised' });
			expect(legend.elements()).toHaveLength(0);

			await notificationsBox().click();
			await expect.element(notificationsBox()).toBeChecked();
			const rows = legend.getByRole('listitem');
			await expect.element(rows.nth(2)).toBeVisible();
			expect(rows.elements().map((row) => row.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
				'Lageraie 2 · 1,42 ha',
				'Muu uuendusraie 1 · 0,29 ha',
				'Hooldusraie 3 · 4,82 ha'
			]);
			const attribution = document.querySelector('.ol-attribution');
			await expect.poll(() => attribution?.textContent).toContain('Metsateatised');

			await notificationsBox().click();
			expect(map.notificationsVisible).toBe(false);
			await expect.element(legend).not.toBeInTheDocument();
		});

		it('says when the land has none', async () => {
			const map = new MapState(noStands, noStands, nothingNear);
			map.apply(event('parcel', UNIT, collection(square(26, 58, {}))));
			await panel(map);

			await expect.element(page.getByText('Kehtivaid pole')).toBeVisible();
			await expect.element(notificationsBox()).toBeDisabled();
			await expect.element(notificationsBox()).not.toBeChecked();
		});

		it('says when loading failed, and a tick loads again and shows them', async () => {
			const fake = pendingNotifications();
			const map = new MapState(noStands, noStands, {
				...nothingNear,
				notifications: fake.fetchNotifications
			});
			map.apply(event('parcel', UNIT, collection(square(26, 58, {}))));
			await panel(map);
			fake.answers[0].reject(new Error('503'));

			await expect.element(page.getByText('Laadimine ebaõnnestus')).toBeVisible();
			await expect.element(notificationsBox()).toBeEnabled();
			await notificationsBox().click();
			await expect.element(page.getByText('Laen metsateatisi…')).toBeInTheDocument();
			expect(fake.answers).toHaveLength(2);

			fake.answers[1].resolve(notifications(['other', 0.1]));
			await expect.element(notificationsBox()).toBeChecked();
			await expect
				.element(page.getByRole('list', { name: 'Metsateatised' }))
				.toHaveTextContent('Muu');
		});

		describe('clicks (spec 13 §8.4)', () => {
			/** Two notifications and two protected areas over the whole unit at 26, 58. */
			function onEverything() {
				const both = notifications(['tending', 2.77], ['clear_cut', 0.58]);
				for (const [i, feature] of both.features.entries()) {
					Object.assign(feature, square(26, 58, { ...feature.properties }));
					feature.properties.stand = '7';
					feature.properties.work_type = i === 0 ? 'harvendusraie' : 'lageraie';
					feature.properties.number = `5000124868${i}`;
				}
				const found = protection(
					['strict_zone', 'sihtkaitsevöönd', 'overlaps'],
					['protected_area', 'looduskaitseala', 'overlaps']
				);
				for (const feature of found.features)
					Object.assign(feature, { geometry: square(26, 58, {}).geometry });
				const map = new MapState(noStands, noStands, {
					...nothingNear,
					unit: async () => found,
					notifications: async () => both
				});
				map.apply(event('parcel', UNIT, collection(square(26, 58, {}))));
				return map;
			}

			async function clickMiddle() {
				const region = page.getByRole('region', { name: 'Kaart' });
				const { width, height } = region.element().getBoundingClientRect();
				await region.click({ position: { x: width / 2, y: height / 2 } });
			}

			const sectionLines = (dialog: ReturnType<typeof page.getByRole>, heading: string) =>
				dialog
					.getByRole('region', { name: heading })
					.getByRole('listitem')
					.elements()
					.map((li) => li.textContent);

			it('a stand first: its popup lists the notifications before the protection', async () => {
				const composition = {
					cadastral_id: '21401:001:0123',
					stand: '7',
					area_ha: 0.58,
					mean_age: 60,
					inventory_date: '2020-05-01',
					storeys: []
				};
				vi.stubGlobal('fetch', fakeFetch(json(200, composition)).fetchFn);
				try {
					const map = onEverything();
					map.apply(
						event(
							'stands',
							UNIT,
							collection(square(26, 58, { stand: '7', main_species: 'mänd', area_ha: 0.58 }))
						)
					);
					await panel(map);
					await expect.element(protectionBox()).toBeChecked();
					await notificationsBox().click();

					await clickMiddle();
					const dialog = page.getByRole('dialog', { name: 'Eraldis 7' });
					await expect.element(dialog).toBeVisible();
					const headings = dialog
						.getByRole('region')
						.elements()
						.map((section) => section.querySelector('p')?.textContent?.trim());
					expect(headings).toEqual(['Metsateatised', 'Looduskaitse']);
					expect(sectionLines(dialog, 'Metsateatised')).toEqual([
						'Lageraie, kehtib 12.10.2028-ni',
						'Harvendusraie, kehtib 12.10.2028-ni'
					]);
				} finally {
					vi.unstubAllGlobals();
				}
			});

			it('without stands, the notifications; with that layer off, the protection', async () => {
				const map = onEverything();
				await panel(map);
				await expect.element(protectionBox()).toBeChecked();
				await notificationsBox().click();

				await clickMiddle();
				const dialog = page.getByRole('dialog', { name: 'Metsateatised' });
				const blocks = dialog.getByRole('list').first().getByRole('listitem');
				await expect.element(blocks.nth(1)).toBeVisible();
				expect(
					blocks.elements().map((li) => [...li.querySelectorAll('p')].map((p) => p.textContent))
				).toEqual([
					[
						'Lageraie · eraldis 7',
						'0,58 ha',
						'Kehtib 12.10.2028-ni · otsus 13.10.2026',
						'Teatis nr 50001248681'
					],
					[
						'Harvendusraie · eraldis 7',
						'2,77 ha',
						'Kehtib 12.10.2028-ni · otsus 13.10.2026',
						'Teatis nr 50001248680'
					]
				]);
				expect(sectionLines(dialog, 'Looduskaitse')).toEqual([
					'Sihtkaitsevöönd: sihtkaitsevöönd 1',
					'Looduskaitseala: looduskaitseala 2'
				]);

				await userEvent.keyboard('{Escape}');
				expect(dialog.elements()).toHaveLength(0);
				await notificationsBox().click(); // off: the protection popup instead
				await clickMiddle();
				await expect.element(page.getByRole('dialog', { name: 'Looduskaitse' })).toBeVisible();
				expect(dialog.elements()).toHaveLength(0);
			});
		});

		it('is not there in search scope', async () => {
			const map = new MapState(noStands, noStands, nothingNear);
			map.apply(event('matches', 'otsing:Kõnnu|', collection(square(26, 58, { n: 1 }))));
			await panel(map);
			await expect.element(page.getByRole('list', { name: 'Otsingu vasted' })).toBeVisible();
			expect(notificationsBox().elements()).toHaveLength(0);
		});
	});

	describe('the position (spec 15 §8)', () => {
		/** A geolocation whose fixes the test pushes. */
		/** The position layer's colour at the map's centre, as [r, g, b]; null if nothing. */
		function centreColour(): number[] | null {
			const region = page.getByRole('region', { name: 'Kaart' }).element();
			const box = region.getBoundingClientRect();
			for (const canvas of region.querySelectorAll<HTMLCanvasElement>('.position-layer canvas')) {
				const rect = canvas.getBoundingClientRect();
				const scale = canvas.width / rect.width;
				const x = Math.round((box.left + box.width / 2 - rect.left) * scale);
				const y = Math.round((box.top + box.height / 2 - rect.top) * scale);
				const data = canvas.getContext('2d')?.getImageData(x, y, 1, 1).data;
				if (data && data[3] > 200) return [data[0], data[1], data[2]];
			}
			return null;
		}

		it('is hidden without geolocation and disabled in an insecure context', async () => {
			const { gps } = fakeGps({ supported: false });
			const screen = await panel(unitMap(), () => {}, undefined, gps);
			await expect.element(myPosition()).not.toBeInTheDocument();
			screen.unmount();

			const insecure = fakeGps({ secure: false });
			await panel(unitMap(), () => {}, undefined, insecure.gps);
			await expect.element(myPosition()).toBeDisabled();
			await expect
				.element(myPosition())
				.toHaveAttribute('title', 'Asukoht vajab turvalist (HTTPS) ühendust.');
		});

		it('"Minu asukoht" turns the position on and off', async () => {
			const { gps, geolocation } = fakeGps();
			await panel(unitMap(), () => {}, undefined, gps);
			await expect.element(myPosition()).toHaveAttribute('aria-pressed', 'false');
			await myPosition().click();
			expect(gps.wants('map')).toBe(true);
			expect(geolocation.watchPosition).toHaveBeenCalledOnce();
			await expect.element(myPosition()).toHaveAttribute('aria-pressed', 'true');
			await expect.element(myPosition()).toHaveAttribute('title', 'Peida minu asukoht');
			await myPosition().click();
			expect(gps.wants('map')).toBe(false);
			expect(geolocation.clearWatch).toHaveBeenCalled();
			await expect.element(myPosition()).toHaveAttribute('aria-pressed', 'false');
		});

		it('a fix draws the dot where the map centres; a poor one grey', async () => {
			const { gps, fix } = fakeGps();
			await panel(unitMap(), () => {}, undefined, gps);
			await myPosition().click();
			fix([26.01, 58.01]);
			await expect.poll(centreColour).toEqual([0x25, 0x63, 0xeb]);
			fix([26.01, 58.01], 30);
			await expect.poll(centreColour).toEqual([0xa8, 0xa2, 0x9e]);
		});

		it('panning stops following; "Minu asukoht" brings the dot back', async () => {
			const { gps, fix } = fakeGps();
			await panel(unitMap(), () => {}, undefined, gps);
			await myPosition().click();
			fix([26.01, 58.01]);
			await expect.poll(centreColour).toEqual([0x25, 0x63, 0xeb]);
			const region = page.getByRole('region', { name: 'Kaart' });
			const { width, height } = region.element().getBoundingClientRect();
			await userEvent.dragAndDrop(region, region, {
				sourcePosition: { x: width / 2 - 100, y: height / 2 - 60 },
				targetPosition: { x: width / 2 + 50, y: height / 2 + 40 }
			});
			await expect.element(myPosition()).toHaveAttribute('title', 'Too asukoht keskele');
			fix([26.0101, 58.0101]); // not followed
			await expect.poll(centreColour).not.toEqual([0x25, 0x63, 0xeb]);
			await myPosition().click();
			expect(gps.wants('map')).toBe(true);
			await expect.element(myPosition()).toHaveAttribute('title', 'Peida minu asukoht');
			await expect.poll(centreColour).toEqual([0x25, 0x63, 0xeb]);
		});

		describe('dragging needs no focus on the map (spec 16 §9)', () => {
			const BLUE = [0x25, 0x63, 0xeb];
			const region = () => page.getByRole('region', { name: 'Kaart' });
			const close = () => page.getByRole('button', { name: 'Sulge kaart' });

			/**
			 * One finger from `from` to `to` (region pixels). Dispatched, so unlike a real press it
			 * leaves the focus where it is, as a touch drag does.
			 */
			async function touchDrag(from: [number, number], to: [number, number]) {
				const box = region().element().getBoundingClientRect();
				const target = region().element().querySelector('.ol-viewport')!;
				const send = (type: string, share: number) =>
					target.dispatchEvent(
						new PointerEvent(type, {
							pointerType: 'touch',
							pointerId: 5,
							isPrimary: true,
							button: type === 'pointermove' ? -1 : 0,
							buttons: type === 'pointerup' ? 0 : 1,
							clientX: box.left + from[0] + (to[0] - from[0]) * share,
							clientY: box.top + from[1] + (to[1] - from[1]) * share,
							bubbles: true,
							cancelable: true
						})
					);
				send('pointerdown', 0);
				for (let i = 1; i <= 5; i++) {
					send('pointermove', i / 5);
					await new Promise(requestAnimationFrame);
				}
				send('pointerup', 1);
			}

			/** The panel with the position dot in the middle of the map. */
			async function centred() {
				const { gps, fix } = fakeGps();
				await panel(unitMap(), () => {}, undefined, gps);
				await myPosition().click();
				fix([26.01, 58.01]);
				await expect.poll(centreColour).toEqual(BLUE);
				const { width, height } = region().element().getBoundingClientRect();
				return { x: width / 2, y: height / 2 };
			}

			it('one finger drags the map with the focus on a button', async () => {
				const { x, y } = await centred();
				const closeButton = close().element() as HTMLElement;
				closeButton.focus();
				await touchDrag([x + 40, y + 40], [x + 120, y + 120]);
				await expect.poll(centreColour).not.toEqual(BLUE);
				expect(document.activeElement).toBe(closeButton);

				// Back to the middle, then a tap in the box: it must not stop the dragging.
				await myPosition().click();
				await expect.poll(centreColour).toEqual(BLUE);
				await page.getByText('Ortofoto').click();
				expect(region().element().contains(document.activeElement)).toBe(false);
				await touchDrag([x + 40, y + 40], [x + 120, y + 120]);
				await expect.poll(centreColour).not.toEqual(BLUE);
			});

			it('the wheel zooms with the focus on a button', async () => {
				const { x, y } = await centred();
				(close().element() as HTMLElement).focus();
				const box = region().element().getBoundingClientRect();
				// Zooming around a point off the middle moves the dot out of the middle.
				region()
					.element()
					.querySelector('.ol-viewport')!
					.dispatchEvent(
						new WheelEvent('wheel', {
							deltaY: -300,
							clientX: box.left + x + 150,
							clientY: box.top + y + 100,
							bubbles: true,
							cancelable: true
						})
					);
				await expect.poll(centreColour).not.toEqual(BLUE);
			});

			it('a drag from a line point moves the point, not the map', async () => {
				const extent = [26, 58, 26.002, 58.002];
				const [start, end]: LonLat[] = [
					[26.0006, 58.0004],
					[26.0014, 58.0004]
				];
				const map = unitMap();
				await panel(map);
				map.setTool('measure');
				map.addLinePoint(start);
				map.addLinePoint(end);
				expect(map.measurements).toHaveLength(1);
				(close().element() as HTMLElement).focus();

				const [x, y] = pixelOf(end, extent);
				// Once the point is drawn, it can be grabbed (a hover leaves the focus alone).
				await region().hover({ position: { x, y } });
				await expect.poll(() => region().element().style.cursor).toBe('grab');
				await touchDrag([x, y], [x - 40, y - 60]);
				await expect.poll(() => map.measurements[0].points[1]).not.toEqual(end);
				// The point is under the finger, so the map stayed where it was.
				const [toX, toY] = pixelOf(map.measurements[0].points[1], extent);
				expect(Math.hypot(toX - (x - 40), toY - (y - 60))).toBeLessThan(2);
				expect(map.measurements[0].points[0]).toEqual(start);
			});
		});

		it('closing the panel lets go of the position; reopening turns the dot back on', async () => {
			const { gps } = fakeGps();
			const map = unitMap();
			const screen = await panel(map, () => {}, undefined, gps);
			await myPosition().click();
			gps.want('measure', true);
			screen.unmount();
			expect(gps.wants('map')).toBe(false);
			expect(gps.wants('measure')).toBe(false);
			expect(gps.active).toBe(false);

			await panel(map, () => {}, undefined, gps);
			expect(gps.wants('map')).toBe(true);
			expect(gps.wants('measure')).toBe(false);
		});

		describe('measuring on foot (spec 15 §6, §7)', () => {
			/** Inside the unit's square, about 59 m from its west edge, 111 m from its south one. */
			const INSIDE: LonLat = [26.001, 58.001];
			/** About 6 m from the west edge. */
			const NEAR_EDGE: LonLat = [26.0001, 58.001];

			const tapButton = () => page.getByRole('button', { name: 'Lisa punkt' });

			/** The panel with the unit, the multi-point line tool and GPS mode on. */
			async function measuring(onclose: () => void = () => {}, busy = false) {
				const { gps, fix } = fakeGps();
				const map = unitMap();
				const screen = await panel(map, onclose, undefined, gps, busy);
				await pickLineTool('Murdjoon');
				await page.getByRole('button', { name: 'GPS' }).click();
				return { gps, fix, map, screen };
			}

			it('GPS mode wants the position while a measuring tool is on', async () => {
				const { gps } = await measuring();
				expect(gps.wants('measure')).toBe(true);
				await page.getByRole('button', { name: 'Vali', exact: true }).click();
				expect(gps.wants('measure')).toBe(false);
				await page.getByRole('button', { name: 'Mõõda pindala' }).click();
				expect(gps.wants('measure')).toBe(true);
			});

			it('a tap adds a point at the fix, not snapped and not asked far from an edge', async () => {
				const { fix, map } = await measuring();
				fix(INSIDE);
				await tapButton().click();
				expect(map.linePoints).toEqual([INSIDE]);
				expect(map.borderQuestion).toBeNull();
				await tapButton().click(); // standing still: no double point
				expect(map.linePoints).toEqual([INSIDE]);
			});

			it('a tap near an outline asks, and "Pane piirile" puts the point on it', async () => {
				const { fix, map } = await measuring();
				fix(NEAR_EDGE);
				await tapButton().click();
				await expect
					.element(page.getByText('Algpunkt on piirist 6 m kaugusel.'))
					.toBeInTheDocument();
				await expect.element(page.getByTestId('border-ring')).toBeInTheDocument();
				expect(map.linePoints).toEqual([NEAR_EDGE]);
				await page.getByRole('button', { name: 'Pane piirile' }).click();
				expect(map.linePoints[0][0]).toBeCloseTo(26, 7);
				expect(map.linePoints[0][1]).toBeCloseTo(58.001, 7);
				await expect.element(page.getByTestId('border-ring')).not.toBeInTheDocument();
			});

			it('Escape closes the question first, then drops the line', async () => {
				const { fix, map } = await measuring();
				fix(NEAR_EDGE);
				await tapButton().click();
				await expect.element(page.getByText(/Algpunkt on piirist/)).toBeInTheDocument();
				await userEvent.keyboard('{Escape}');
				expect(map.borderQuestion).toBeNull();
				expect(map.linePoints).toEqual([NEAR_EDGE]); // as "Jäta siia"
				await userEvent.keyboard('{Escape}');
				expect(map.linePoints).toEqual([]);
			});

			it('a recording track takes each good fix, not a poor one', async () => {
				const { fix, map } = await measuring();
				await page.getByRole('button', { name: 'Rada' }).click();
				fix(INSIDE);
				await page.getByRole('button', { name: 'Alusta' }).click();
				expect(map.recording).toBe(true);
				fix([26.001, 58.0011]); // 11 m on
				await expect.poll(() => map.track.length).toBe(2);
				fix([26.001, 58.0012], 30); // poor: skipped
				fix([26.001, 58.00121], 30);
				expect(map.track).toHaveLength(2);
				await page.getByRole('button', { name: 'Peata' }).click();
				fix([26.001, 58.0013]);
				expect(map.track).toHaveLength(2); // paused
				await page.getByRole('button', { name: 'Lõpeta' }).click();
				expect(map.recording).toBe(false);
				expect(map.measurements[0].points).toEqual([INSIDE, [26.001, 58.0011]]);
			});

			describe('"GPS-rada" in the distance menu (spec 16 §5.7)', () => {
				const BLUE = [0x25, 0x63, 0xeb];
				const row = (name: string) => page.getByRole('menuitemradio', { name });
				const openMenu = () => page.getByRole('button', { name: 'Mõõda kaugust' }).click();

				it('is hidden without geolocation, disabled with the reason when insecure', async () => {
					const none = fakeGps({ supported: false });
					const screen = await panel(unitMap(), () => {}, undefined, none.gps);
					await openMenu();
					await expect.element(row('Murdjoon')).toBeVisible();
					await expect.element(row('GPS-rada')).not.toBeInTheDocument();
					screen.unmount();

					const insecure = fakeGps({ secure: false });
					await panel(unitMap(), () => {}, undefined, insecure.gps);
					await openMenu();
					const reason = 'Asukoht vajab turvalist (HTTPS) ühendust.';
					await expect.element(row('GPS-rada')).toBeDisabled();
					await expect.element(row('GPS-rada')).toHaveAttribute('title', reason);
					await expect.element(row('GPS-rada')).toHaveTextContent(reason);
					// The arrow keys skip it.
					await expect.element(row('Sirgjoon')).toHaveFocus();
					await userEvent.keyboard('{ArrowUp}');
					await expect.element(row('Murdjoon')).toHaveFocus();
				});

				it('one pick: track mode, the position on, the map to the dot; the check follows', async () => {
					const { gps, fix } = fakeGps();
					const map = unitMap();
					await panel(map, () => {}, undefined, gps);
					await openMenu();
					await expect.element(row('GPS-rada')).toHaveTextContent('Kõnni joon läbi');
					await userEvent.keyboard('{ArrowDown}{ArrowDown}');
					await expect.element(row('GPS-rada')).toHaveFocus();
					await userEvent.keyboard('{Enter}');
					expect([map.tool, map.gpsMode, map.gpsTrack]).toEqual(['path', true, true]);
					expect(gps.wants('measure')).toBe(true);
					expect(gps.wants('map')).toBe(true);
					expect(map.recording).toBe(false);
					await expect
						.element(page.getByText('Rada pole alustatud. Vajuta „Alusta“ ja kõnni.'))
						.toBeVisible();
					fix([26.01, 58.01]);
					await expect.poll(centreColour).toEqual(BLUE);

					await openMenu();
					await expect.element(row('GPS-rada')).toHaveAttribute('aria-checked', 'true');
					await expect.element(row('GPS-rada')).toHaveFocus();
					await expect.element(row('Murdjoon')).toHaveAttribute('aria-checked', 'false');
					await row('Murdjoon').click();
					expect([map.tool, map.gpsMode, map.gpsTrack]).toEqual(['path', true, false]);
					await openMenu();
					await expect.element(row('Murdjoon')).toHaveAttribute('aria-checked', 'true');
					await expect.element(row('GPS-rada')).toHaveAttribute('aria-checked', 'false');
				});

				it('"Alusta" brings the map back to the dot, turned on if it was off', async () => {
					const { gps, fix } = fakeGps();
					const map = unitMap();
					await panel(map, () => {}, undefined, gps);
					await pickLineTool('GPS-rada');
					fix([26.01, 58.01]);
					await expect.poll(centreColour).toEqual(BLUE);
					await myPosition().click(); // the dot no longer followed
					expect(gps.wants('map')).toBe(false);
					fix([26.02, 58.02]);
					await expect.poll(centreColour).not.toEqual(BLUE);
					await page.getByRole('button', { name: 'Alusta' }).click();
					expect(map.recording).toBe(true);
					expect(gps.wants('map')).toBe(true);
					await expect.element(myPosition()).toHaveAttribute('title', 'Peida minu asukoht');
					// And follows it from there, also out of the view.
					await expect.poll(centreColour).toEqual(BLUE);
					fix([26.03, 58.03]);
					await expect.poll(centreColour).toEqual(BLUE);
				});

				it('asks for the permission again after a refusal', async () => {
					const { gps, geolocation } = fakeGps();
					await panel(unitMap(), () => {}, undefined, gps);
					await pickLineTool('GPS-rada');
					const refuse = geolocation.watchPosition.mock.calls[0] as unknown as [
						PositionCallback,
						PositionErrorCallback
					];
					refuse[1]({ code: 1 } as GeolocationPositionError);
					expect(gps.status).toBe('denied');
					await expect
						.element(page.getByText('Asukoha luba puudub.', { exact: true }))
						.toBeVisible();
					await pickLineTool('GPS-rada');
					expect(geolocation.watchPosition).toHaveBeenCalledTimes(2);
					expect(gps.status).toBe('starting');
				});
			});

			describe('locked while a track records (spec 15 §7.4)', () => {
				const LOCKED = 'Rada salvestub. Lõpeta rada enne.';
				const closeButton = () => page.getByRole('button', { name: 'Sulge kaart' });

				/** `measuring()` with a track started at `INSIDE`. */
				async function recording(onclose: () => void = () => {}) {
					const measured = await measuring(onclose);
					await page.getByRole('button', { name: 'Rada' }).click();
					measured.fix(INSIDE);
					await page.getByRole('button', { name: 'Alusta' }).click();
					expect(measured.map.recording).toBe(true);
					return measured;
				}

				it("can't be closed, with the ✕ or Escape; the banner says why", async () => {
					const onclose = vi.fn();
					const { fix, map } = await recording(onclose);
					await expect.element(closeButton()).toBeDisabled();
					await expect.element(closeButton()).toHaveAttribute('title', LOCKED);
					await userEvent.keyboard('{Escape}');
					expect(onclose).not.toHaveBeenCalled();
					expect(map.recording).toBe(true); // nor drops the track
					expect(map.track).toHaveLength(1);

					const banner = page.getByTestId('track-banner');
					await expect.element(banner).toHaveTextContent('Rada salvestub · 0 m');
					fix([26.001, 58.0011]); // 11 m on
					await expect.element(banner).toHaveTextContent('Rada salvestub · 11 m');
					await page.getByRole('button', { name: 'Peata' }).click();
					await expect.element(banner).toHaveTextContent('Rada on peatatud · 11 m');
					await expect.element(banner).toHaveClass('bg-amber-50');
					await page.getByRole('button', { name: 'Jätka' }).click();
					await expect.element(banner).toHaveTextContent('Rada salvestub · 11 m');
					await expect.element(banner).toHaveClass('bg-red-50');
					await page.getByRole('button', { name: 'Peata' }).click();
					await userEvent.keyboard('{Escape}'); // still locked while paused
					expect(onclose).not.toHaveBeenCalled();

					await page.getByRole('button', { name: 'Lõpeta' }).click();
					await expect.element(banner).not.toBeInTheDocument();
					await expect.element(closeButton()).toBeEnabled();
					await userEvent.keyboard('{Escape}');
					expect(onclose).toHaveBeenCalledOnce();
				});

				const cancel = () => page.getByRole('button', { name: 'Katkesta', exact: true });
				const back = () => page.getByRole('button', { name: 'Tagasi', exact: true });
				const discard = () => page.getByRole('group', { name: /^Loobu rajast\?/ });

				it('"Katkesta" asks first: the track goes only with "Loobu"', async () => {
					const { map, fix } = await recording();
					fix([26.001, 58.0011]); // 11 m on
					await expect.poll(() => map.track.length).toBe(2);
					await cancel().click();
					await expect
						.element(discard())
						.toHaveTextContent('Loobu rajast? 11 m läheb kaotsi. Loobu Tagasi');
					await expect.element(back()).toHaveFocus();
					await expect.element(cancel()).not.toBeInTheDocument();
					expect(map.recording).toBe(true);

					// It goes on recording under the question, and after "Tagasi".
					fix([26.001, 58.0012]);
					await expect.poll(() => map.track.length).toBe(3);
					await back().click();
					await expect.element(discard()).not.toBeInTheDocument();
					await expect.element(cancel()).toHaveFocus();
					fix([26.001, 58.0013]);
					await expect.poll(() => map.track.length).toBe(4);

					await cancel().click();
					await userEvent.keyboard('{Escape}'); // as "Tagasi"
					await expect.element(discard()).not.toBeInTheDocument();
					expect(map.recording).toBe(true);

					await cancel().click();
					await page.getByRole('button', { name: 'Loobu', exact: true }).click();
					expect(map.recording).toBe(false);
					expect(map.measurements).toEqual([]);
					await expect.element(closeButton()).toBeEnabled();
					await expect.element(page.getByText('Rada salvestub')).not.toBeInTheDocument();
					await expect.element(page.getByText('Salvestatud:')).not.toBeInTheDocument();
				});

				it('"Loobu rajast?" closes when the track ends or another question opens', async () => {
					const { map, fix } = await recording();
					fix([26.001, 58.0011]);
					await expect.poll(() => map.track.length).toBe(2);
					await cancel().click();
					await expect.element(discard()).toBeVisible();
					await page.getByRole('button', { name: 'Mõõda pindala' }).click();
					await expect.element(discard()).not.toBeInTheDocument();
					await expect.element(page.getByText('Rada on pooleli. Lõpeta see enne?')).toBeVisible();

					// And the other way round.
					await cancel().click();
					await expect.element(discard()).toBeVisible();
					expect(map.toolSwitch).toBeNull();

					map.finishLine();
					await expect.element(discard()).not.toBeInTheDocument();
					await page.getByRole('button', { name: 'Alusta' }).click();
					await expect.element(cancel()).toBeVisible();
					await expect.element(discard()).not.toBeInTheDocument();
				});

				it('"Katkesta" also asks with the end question open, which then closes', async () => {
					const { map, fix } = await recording();
					fix(NEAR_EDGE);
					await expect.poll(() => map.track.length).toBe(2);
					await page.getByRole('button', { name: 'Lõpeta' }).click();
					await expect.element(page.getByText(/Lõpp-punkt on piirist/)).toBeVisible();
					await cancel().click();
					await expect.element(discard()).toBeVisible();
					expect(map.borderQuestion).toBeNull();
					expect(map.recording).toBe(true);
				});

				it('a track whose points were all taken back can still be dropped', async () => {
					const { map } = await recording();
					await page.getByRole('button', { name: 'Võta tagasi' }).click();
					expect(map.track).toEqual([]);
					expect(map.recording).toBe(true);
					await cancel().click();
					await page.getByRole('button', { name: 'Loobu', exact: true }).click();
					expect(map.recording).toBe(false);
				});

				it('says "Salvestatud: 11 m" for 4 s after a track is finished', async () => {
					const { map, fix } = await recording();
					fix([26.001, 58.0011]);
					await expect.poll(() => map.track.length).toBe(2);
					const saved = page.getByText('Salvestatud: 11 m');
					await expect.element(saved).not.toBeInTheDocument();
					await page.getByRole('button', { name: 'Lõpeta' }).click();
					await expect.element(saved).toBeVisible();
					const since = performance.now();
					const hint = page.getByText('Rada pole alustatud. Vajuta „Alusta“ ja kõnni.');
					await expect.element(hint).not.toBeInTheDocument();
					await expect.element(hint, { timeout: 6000 }).toBeVisible();
					expect(performance.now() - since).toBeGreaterThan(3000);
					await expect.element(saved).not.toBeInTheDocument();
				});

				it('says it in the next tool too, after "Lõpeta rada"', async () => {
					const { map, fix } = await recording();
					fix([26.001, 58.0011]);
					await expect.poll(() => map.track.length).toBe(2);
					await page.getByRole('button', { name: 'Vali', exact: true }).click();
					await page.getByRole('button', { name: 'Lõpeta rada' }).click();
					expect(map.tool).toBe('select');
					await expect.element(page.getByText('Salvestatud: 11 m')).toBeVisible();
				});

				it('a long track is not called a full line', async () => {
					const { map } = await recording();
					for (let i = 1; i <= 120; i++) map.addTrackFix([26.001, 58.001 + i * 0.0001]);
					expect(map.track.length).toBeGreaterThan(100);
					await expect.element(page.getByText(/^Klõpsa järgmist punkti\./)).toBeVisible();
					await expect.element(page.getByText(/Kõige rohkem 100 punkti/)).not.toBeInTheDocument();
				});

				it('another tool asks first: "Tagasi", "Katkesta rada", "Lõpeta rada"', async () => {
					const { map, fix } = await recording();
					const question = () => page.getByText('Rada on pooleli. Lõpeta see enne?');
					const areaTool = () => page.getByRole('button', { name: 'Mõõda pindala' });

					await areaTool().click();
					await expect.element(question()).toBeVisible();
					expect(map.tool).toBe('path');
					expect(map.recording).toBe(true);
					await expect.element(page.getByRole('button', { name: 'Lõpeta rada' })).toBeDisabled();
					await page.getByRole('button', { name: 'Tagasi', exact: true }).click();
					await expect.element(question()).not.toBeInTheDocument();
					expect(map.recording).toBe(true);

					fix([26.001, 58.0011]);
					await expect.poll(() => map.track.length).toBe(2);
					await areaTool().click();
					await page.getByRole('button', { name: 'Lõpeta rada' }).click();
					expect(map.recording).toBe(false);
					expect(map.measurements).toHaveLength(1);
					expect(map.tool).toBe('area');
					await expect.element(question()).not.toBeInTheDocument();

					await pickLineTool('GPS-rada');
					await page.getByRole('button', { name: 'Alusta' }).click();
					await areaTool().click();
					await page.getByRole('button', { name: 'Katkesta rada' }).click();
					expect(map.recording).toBe(false);
					expect(map.measurements).toHaveLength(1);
					expect(map.tool).toBe('area');
				});

				it('Escape closes the tool switch question first', async () => {
					const { map } = await recording();
					await page.getByRole('button', { name: 'Vali', exact: true }).click();
					expect(map.toolSwitch).toBe('select');
					await userEvent.keyboard('{Escape}');
					expect(map.toolSwitch).toBeNull();
					expect(map.recording).toBe(true);
				});

				it('"Alusta" waits while an answer streams', async () => {
					const { fix, screen } = await measuring(() => {}, true);
					await page.getByRole('button', { name: 'Rada' }).click();
					fix(INSIDE);
					const start = page.getByRole('button', { name: 'Alusta' });
					await expect.element(start).toBeDisabled();
					await expect.element(start).toHaveAttribute('title', 'Ootan vastust.');
					// `rerender` replaces every prop, so the panel lets go of the position and asks
					// again (in the app only `busy` changes): a new fix.
					await screen.rerender({ busy: false });
					fix(INSIDE);
					await expect.element(start).toBeEnabled();
					await expect.element(start).toHaveAttribute('title', 'Alusta rada sinu asukohast');
				});
			});
		});
	});

	describe('on a phone (spec 16 §5.1, §6, §7)', () => {
		beforeEach(() => page.viewport(...PHONE));

		const region = () => page.getByRole('region', { name: 'Kaart' });
		const layers = () => page.getByRole('button', { name: 'Kihid' });
		const popover = () => page.getByRole('dialog', { name: 'Kihid' });
		const measuringPart = () => page.getByRole('region', { name: 'Mõõtmine' });
		const tools = () => page.getByRole('group', { name: 'Tööriist' });
		const box = (locator: { element(): Element }) => locator.element().getBoundingClientRect();

		it('has no box over the map, no zoom buttons and 44 px map buttons', async () => {
			const { gps } = fakeGps();
			await panel(unitMap(), () => {}, undefined, gps);
			expect(page.getByRole('group', { name: 'Aluskaart' }).elements()).toHaveLength(0);
			expect(page.getByRole('checkbox').elements()).toHaveLength(0);
			expect(page.getByRole('group', { name: 'Suumimine' }).elements()).toHaveLength(0);
			expect(measuringPart().elements()).toHaveLength(0);

			const buttons = [layers(), myPosition(), ...tools().getByRole('button').all()];
			expect(buttons).toHaveLength(6);
			for (const button of buttons) {
				expect(box(button).width).toBeGreaterThanOrEqual(44);
				expect(box(button).height).toBeGreaterThanOrEqual(44);
			}
			expect(box(myPosition()).top).toBeGreaterThan(box(layers()).bottom);
		});

		it('"Kihid" switches the basemap and the layers', async () => {
			const map = unitMap();
			await panel(map);
			await expect.element(layers()).toHaveAttribute('aria-expanded', 'false');
			await layers().click();
			await expect.element(layers()).toHaveAttribute('aria-expanded', 'true');
			expect(box(popover()).right).toBeLessThan(box(layers()).left);

			const photo = popover().getByRole('button', { name: 'Ortofoto' });
			await photo.click();
			await expect.element(photo).toHaveAttribute('aria-pressed', 'true');
			const units = popover().getByRole('checkbox', { name: 'Katastriüksus' });
			expect(box({ element: () => units.element().closest('label')! }).height).toBe(40);
			await units.click();
			expect(map.unitsVisible).toBe(false);
			await expect.element(popover()).toBeInTheDocument(); // still open

			await layers().click();
			await expect.element(popover()).not.toBeInTheDocument();
		});

		it('"Kihid" closes on a tap outside, on Escape and when a tool is picked', async () => {
			const onclose = vi.fn();
			const map = unitMap();
			await panel(map, onclose);
			await layers().click();
			await region().click({ position: { x: 60, y: 400 } });
			await expect.element(popover()).not.toBeInTheDocument();

			await layers().click();
			await popover().getByRole('button', { name: 'Ortofoto' }).click();
			await userEvent.keyboard('{Escape}');
			await expect.element(popover()).not.toBeInTheDocument();
			expect(document.activeElement).toBe(layers().element());
			expect(onclose).not.toHaveBeenCalled();

			await layers().click();
			// From the keyboard: no press outside, only the pick.
			(tools().getByRole('button', { name: 'Mõõda pindala' }).element() as HTMLElement).focus();
			await userEvent.keyboard('{Enter}');
			expect(map.tool).toBe('area');
			await expect.element(popover()).not.toBeInTheDocument();
		});

		it('Escape closes "Kihid" before it drops the line being drawn', async () => {
			const map = unitMap();
			await panel(map);
			await pickLineTool('Murdjoon');
			map.addLinePoint([26.0005, 58.0005]);
			await layers().click();
			await userEvent.keyboard('{Escape}');
			await expect.element(popover()).not.toBeInTheDocument();
			expect(map.linePoints).toHaveLength(1);
			await userEvent.keyboard('{Escape}');
			expect(map.linePoints).toHaveLength(0);
		});

		it('"Kihid" has the legends and the highlight, whose ✕ removes it', async () => {
			const map = unitMap();
			const stand = square(26, 58, {
				stand: '7',
				cadastral_id: 'A',
				main_species_code: 'MA',
				main_species: 'mänd',
				area_ha: 1.5
			});
			map.apply(event('stands', 'ky:A', collection(stand)));
			map.highlightStand('7', 'A');
			await panel(map);
			expect(popover().elements()).toHaveLength(0); // a highlight doesn't open it
			await layers().click();
			await expect
				.element(popover().getByRole('list', { name: 'Peapuuliigid' }))
				.toHaveTextContent('1,50 ha');
			await expect.element(popover().getByText('Esile tõstetud:')).toBeVisible();
			await popover().getByRole('button', { name: 'Eemalda esiletõstmine' }).click();
			expect(map.highlight).toBeNull();
		});

		it('"Kihid" lists the search matches', async () => {
			const map = new MapState(noStands, noStands, nothingNear);
			const match = square(24, 57.9, { n: 1, name: 'Kõnnu', municipality: 'Tõrva vald' });
			map.apply(event('matches', 'otsing:Kõnnu|', collection(match)));
			await panel(map);
			await layers().click();
			const row = popover().getByRole('button', { name: /Kõnnu, Tõrva vald/ });
			expect(box(row).height).toBeGreaterThanOrEqual(40);
		});

		it('"Kihid" scrolls and ends above the tools on a low screen', async () => {
			await page.viewport(844, 390);
			await panel(unitMap());
			await layers().click();
			const list = popover().element();
			await expect
				.poll(() => box(tools()).top - list.getBoundingClientRect().bottom)
				.toBeCloseTo(12, 0);
			expect(list.scrollHeight).toBeGreaterThan(list.clientHeight);
		});

		it('"Mõõtmine" is at the bottom, with the tools 12 px above it', async () => {
			const { gps, fix } = fakeGps();
			const map = unitMap();
			await panel(map, () => {}, undefined, gps);
			const mapBox = box(region());
			await pickLineTool('Murdjoon');
			await expect.element(measuringPart()).toBeVisible();
			await expect.poll(() => box(measuringPart()).top - box(tools()).bottom).toBeCloseTo(12, 0);
			expect(box(measuringPart()).bottom).toBeCloseTo(mapBox.bottom, 0);

			// Nothing is lost: GPS is in the sheet, at most half the map high.
			await measuringPart().getByRole('button', { name: 'Näita kõike' }).click();
			await measuringPart().getByRole('button', { name: 'GPS' }).click();
			fix([26.001, 58.001]);
			await measuringPart().getByRole('button', { name: 'Lisa punkt' }).click();
			expect(map.linePoints).toEqual([[26.001, 58.001]]);
			expect(box(measuringPart()).height).toBeLessThanOrEqual(mapBox.height / 2 + 1);
		});

		it('a tap beside the tools reaches the map', async () => {
			const map = unitMap();
			await panel(map);
			await pickLineTool('Sirgjoon');
			await expect.element(measuringPart()).toBeVisible();
			await expect.poll(() => box(measuringPart()).top - box(tools()).bottom).toBeCloseTo(12, 0);
			const y = box(tools()).top + 20 - box(region()).top;
			await region().click({ position: { x: 320, y } });
			await expect.poll(() => map.linePoints.length).toBe(1);
		});

		it('the distance menu has thumb-sized rows and stays on a low map', async () => {
			const { gps } = fakeGps();
			await panel(unitMap(), () => {}, undefined, gps);
			await page.getByRole('button', { name: 'Mõõda kaugust' }).click();
			const menu = page.getByRole('menu', { name: 'Kauguse mõõtmine' });
			await expect.poll(() => menu.element().getAnimations().length).toBe(0);
			for (const row of menu.getByRole('menuitemradio').all()) {
				expect(box(row).height).toBeGreaterThanOrEqual(44);
			}
			await page.viewport(844, 390);
			await expect.poll(() => box(menu).top).toBeGreaterThanOrEqual(box(region()).top);
			await menu.getByRole('menuitemradio', { name: 'GPS-rada' }).click();
			await expect.element(measuringPart()).toBeVisible();
			await page.getByRole('button', { name: 'Mõõda kaugust' }).click();
			await expect.poll(() => box(menu).top).toBeGreaterThanOrEqual(box(region()).top);
		});

		it('the attribution is at the top left, not under anything', async () => {
			const { gps } = fakeGps();
			await panel(unitMap(), () => {}, undefined, gps);
			await pickLineTool('Sirgjoon');
			const find = () => region().element().querySelector('.ol-attribution ul');
			await expect.poll(() => find()?.textContent).toContain('Maa- ja Ruumiamet');
			const list = find()!;
			const { left, right, top, bottom } = list.getBoundingClientRect();
			const mapBox = box(region());
			expect(left - mapBox.left).toBeLessThan(2);
			expect(top - mapBox.top).toBeLessThan(2);
			expect(right).toBeLessThan(box(layers()).left);
			for (const [x, y] of [
				[left + 8, top + 4],
				[right - 8, top + 4],
				[left + 8, bottom - 4]
			]) {
				expect(list.contains(document.elementFromPoint(x, y))).toBe(true);
			}
		});

		it('keeps an open line and the map when the window becomes wide', async () => {
			const map = unitMap();
			await panel(map);
			await pickLineTool('Murdjoon');
			map.addLinePoint([26.0005, 58.0005]);
			await layers().click();
			await page.viewport(...WIDE);
			await expect.element(page.getByRole('group', { name: 'Suumimine' })).toBeVisible();
			await expect.element(popover()).not.toBeInTheDocument();
			await expect.element(measuringPart()).not.toBeInTheDocument();
			await expect.element(page.getByText('Mõõtmine', { exact: true })).toBeVisible();
			expect(map.linePoints).toHaveLength(1);
		});

		describe('the bar, the sheet and the pill (spec 16 §5)', () => {
			const button = (name: string) => page.getByRole('button', { name, exact: true });
			const status = () => measuringPart().getByRole('status');
			const row = () => page.getByTestId('bar-row').element();
			const sheet = () => page.getByTestId('sheet');
			const banner = () => page.getByTestId('track-banner');
			const pill = () => page.getByTitle('Näita mõõtmist');
			const near = (meters: number): LonLat => [26.001, 58 + meters / 111_320];

			/** A finger from the middle of `target`, `dy` px down (or up). */
			function swipe(target: Element, dy: number) {
				const { left, top, width, height } = target.getBoundingClientRect();
				const [clientX, y] = [left + width / 2, top + height / 2];
				const common = { bubbles: true, pointerId: 7, isPrimary: true, pointerType: 'touch' };
				target.dispatchEvent(new PointerEvent('pointerdown', { ...common, clientX, clientY: y }));
				target.dispatchEvent(
					new PointerEvent('pointerup', { ...common, clientX, clientY: y + dy })
				);
			}

			async function phone({ onclose = () => {}, busy = false } = {}) {
				const { gps, fix } = fakeGps();
				const map = unitMap();
				await panel(map, onclose, undefined, gps, busy);
				return { gps, fix, map };
			}

			/** "GPS-rada" picked, a good fix, "● Alusta" pressed: far from the outlines, no question. */
			async function track(options?: { onclose?: () => void }) {
				const all = await phone(options);
				await pickLineTool('GPS-rada');
				all.fix([26.001, 58.001]);
				await button('Alusta').click();
				expect(all.map.recording).toBe(true);
				return all;
			}

			it('a line by tapping: its total, "Lõpeta" and undo; the buttons work', async () => {
				const { map } = await phone();
				await pickLineTool('Murdjoon');
				await expect.element(status()).toHaveTextContent('Puuduta alguspunkti.');
				map.addLinePoint([26.0005, 58.0005]);
				await expect.element(button('Lõpeta')).toBeDisabled();
				map.addLinePoint([26.0005, 58.001]);
				map.addLinePoint([26.0005, 58.0015]);
				await expect
					.element(status())
					.toHaveTextContent(/^Kokku 111 m\s*Puuduta järgmist punkti\.$/);
				await button('Võta tagasi').click();
				expect(map.linePoints).toHaveLength(2);
				for (const locator of measuringPart().getByRole('button').all()) {
					expect(box(locator).width).toBeGreaterThanOrEqual(44);
					expect(box(locator).height).toBeGreaterThanOrEqual(44);
				}
				await button('Lõpeta').click();
				expect(map.measurements).toHaveLength(1);
				await button('Vali').click();
				await expect.element(status()).toHaveTextContent('1 mõõtmine');
			});

			it('an area by tapping: undo takes back its corner', async () => {
				const { map } = await phone();
				await button('Mõõda pindala').click();
				map.addAreaPoint([26.0005, 58.0005]);
				map.addAreaPoint([26.0005, 58.001]);
				await expect.element(status()).toHaveTextContent('Ala · 2 punkti');
				await button('Võta tagasi').click();
				expect(map.areaPoints).toHaveLength(1);
			});

			it('"● Alusta" and "Lisa punkt" wait for the fix, with the box\'s reasons', async () => {
				const { map, fix } = await phone();
				await pickLineTool('GPS-rada');
				await expect.element(status()).toHaveTextContent('Rada Otsin asukohta…');
				await expect.element(button('Alusta')).toBeDisabled();
				await expect.element(button('Alusta')).toHaveAttribute('title', 'Ootan täpset asukohta.');
				fix([26.001, 58.001], 45);
				await expect.element(status()).toHaveTextContent('Rada Ootan täpset asukohta.');
				fix([26.001, 58.001]);
				await expect.element(status()).toHaveTextContent(/Pole alustatud/);
				expect(banner().elements()).toHaveLength(0);
				expect(box(button('Alusta')).height).toBe(48);

				await pickLineTool('Murdjoon');
				await button('Lisa punkt').click();
				expect(map.linePoints).toEqual([[26.001, 58.001]]);
				fix([26.001, 58.001], 45);
				await expect.element(button('Lisa punkt')).toBeDisabled();
				await expect
					.element(button('Lisa punkt'))
					.toHaveAttribute('title', 'Ootan täpset asukohta.');
				await expect.element(status()).toHaveTextContent('Täpsus ±45 m on halb.');
			});

			it('"● Alusta" waits for an answer', async () => {
				const { fix } = await phone({ busy: true });
				await pickLineTool('GPS-rada');
				fix([26.001, 58.001]);
				await expect.element(status()).toHaveTextContent('Ootan vastust.');
				await expect.element(button('Alusta')).toBeDisabled();
			});

			it('a track: recording and paused look different; it is said in the bar only', async () => {
				const { map, fix } = await track();
				expect(banner().elements()).toHaveLength(1);
				expect(measuringPart().element().contains(banner().element())).toBe(true);
				await expect.element(banner()).toHaveTextContent('0 m Salvestan Kõnni veel veidi.');
				await expect.element(button('Lõpeta')).toBeDisabled();
				await expect.element(measuringPart()).toHaveClass('bg-red-50');
				fix([26.001, 58.0011]);
				await expect.element(banner()).toHaveTextContent('11 m Salvestan · ±6 m');

				await button('Peata').click();
				expect(map.paused).toBe(true);
				await expect.element(banner()).toHaveTextContent('11 m Peatatud');
				await expect.element(measuringPart()).toHaveClass('bg-amber-50');
				await button('Jätka').click();
				expect(map.paused).toBe(false);

				await button('Lõpeta').click();
				await expect.element(status()).toHaveTextContent('Rada Salvestatud: 11 m');
				expect(banner().elements()).toHaveLength(0);
				await expect.element(measuringPart()).toHaveClass('bg-white');
			});

			it('the ✕ and "GPS" of a recording track only say why not', async () => {
				const onclose = vi.fn();
				const { map, fix } = await track({ onclose });
				fix([26.001, 58.0011]);
				const close = button('Sulge kaart');
				await expect.element(close).toHaveAttribute('aria-disabled', 'true');
				await close.click({ force: true });
				await expect.element(status()).toHaveTextContent('Lõpeta rada enne.');
				await expect
					.poll(() => status().element().textContent, { timeout: 6000 })
					.not.toContain('Lõpeta rada enne.');

				await button('Näita kõike').click();
				await expect.poll(() => sheet().element().getAnimations().length).toBe(0);
				await button('GPS').click({ force: true });
				await expect.element(status()).toHaveTextContent('Lõpeta rada enne.');
				expect([map.gpsMode, map.recording]).toEqual([true, true]);
				expect(onclose).not.toHaveBeenCalled();

				await button('Lõpeta').click();
				await close.click();
				expect(onclose).toHaveBeenCalledOnce();
			});

			it('⌃ and ⌄, swipes and Escape move between bar, sheet and pill', async () => {
				const onclose = vi.fn();
				const { map } = await phone({ onclose });
				await pickLineTool('Murdjoon');
				map.addLinePoint([26.0005, 58.0005]);

				await button('Näita kõike').click();
				await expect.element(sheet()).toBeVisible();
				await expect.element(button('Katkesta')).toBeVisible();
				await button('Peida').click();
				await expect.element(sheet()).not.toBeInTheDocument();

				swipe(row(), -40);
				await expect.element(sheet()).toBeVisible();
				await userEvent.keyboard('{Escape}');
				await expect.element(sheet()).not.toBeInTheDocument();
				await expect.element(button('Näita kõike')).toHaveFocus();
				expect(map.linePoints).toHaveLength(1);

				swipe(row(), -40);
				await expect.element(sheet()).toBeVisible();
				swipe(row(), 300); // one step, however long
				await expect.element(sheet()).not.toBeInTheDocument();
				await expect.element(button('Näita kõike')).toBeVisible();

				swipe(row(), 15); // too short
				await expect.element(measuringPart()).toBeVisible();
				swipe(button('Võta tagasi').element(), 40); // from a button: a swipe, not a tap
				await expect.element(pill()).toHaveTextContent('Kokku 0 m');
				await expect.element(measuringPart()).not.toBeInTheDocument();
				expect(map.linePoints).toHaveLength(1);
				await pill().click();
				await expect.element(measuringPart()).toBeVisible();
				await expect.element(button('Näita kõike')).toHaveFocus();
				expect(onclose).not.toHaveBeenCalled();
			});

			it("the pill is in the tools' row, and picking a tool brings the bar back", async () => {
				await phone();
				await pickLineTool('Murdjoon');
				swipe(row(), 40);
				await expect.element(pill()).toHaveTextContent('Mõõtmine');
				await expect.poll(() => box(region()).bottom - box(tools()).bottom).toBeCloseTo(28, 0);
				const [a, b] = [box(tools()), box(pill())];
				expect(b.height).toBe(48);
				expect((a.top + a.bottom) / 2).toBeCloseTo((b.top + b.bottom) / 2, 0);
				expect(b.left).toBeGreaterThan(a.right);
				await button('Mõõda pindala').click();
				await expect.element(status()).toHaveTextContent('Puuduta esimest nurka.');
				expect(pill().elements()).toHaveLength(0);
			});

			it('the pill of a track is red, amber when paused; a warning brings the bar', async () => {
				const { map, fix } = await track();
				fix([26.001, 58.0011]);
				await expect.element(banner()).toHaveTextContent('11 m');
				swipe(row(), 40);
				const red = button('Rada salvestub, 11 m');
				await expect.element(red).toHaveClass('bg-red-600');
				await expect.element(measuringPart()).not.toBeInTheDocument();
				expect(banner().element()).toBe(red.element());
				map.pauseTrack();
				await expect.element(button('Rada on peatatud, 11 m')).toHaveClass('bg-amber-400');
				map.resumeTrack();
				fix([26.001, 58.0011], 45);
				await expect.element(status()).toHaveTextContent('Täpsus ±45 m on halb.');
				// It can be hidden again, and stays hidden while nothing new is wrong.
				swipe(row(), 40);
				await expect.element(pill()).toBeVisible();
				fix([26.001, 58.0011], 50);
				await new Promise((done) => setTimeout(done, 100));
				await expect.element(pill()).toBeVisible();
			});

			it('the sheet is at most half the map, scrolls, and the tools stay above it', async () => {
				const { map } = await phone();
				for (const lat of [58.0005, 58.0007, 58.0009, 58.0011]) {
					map.addLinePoint([26.0005, lat]);
					map.addLinePoint([26.0015, lat]);
				}
				await pickLineTool('Murdjoon');
				map.addLinePoint([26.0005, 58.0005]);
				await button('Näita kõike').click();
				await expect
					.poll(() => box(measuringPart()).height)
					.toBeCloseTo(box(region()).height / 2, 0);
				const body = sheet().element();
				expect(body.scrollHeight).toBeGreaterThan(body.clientHeight);
				expect(getComputedStyle(body).overscrollBehaviorY).toBe('contain');
				await expect.poll(() => box(measuringPart()).top - box(tools()).bottom).toBeCloseTo(12, 0);
				expect(box(button('GPS')).top).toBeCloseTo(box(button('Katkesta')).top, 0);
			});

			it('an end question opens the sheet, blocks, and gives the pill back', async () => {
				const { map, fix } = await track();
				fix(near(4)); // 4 m from the unit's southern edge
				await expect.poll(() => map.linePoints.length).toBe(2);
				swipe(row(), 40);
				await expect.element(pill()).toBeVisible();
				map.finishLine();
				await expect.element(sheet()).toBeVisible();
				await expect.element(status()).toHaveTextContent('Rada lõpeb');
				await expect.element(button('Pane piirile')).toBeInViewport({ ratio: 1 });
				for (const name of ['Peida', 'Lõpeta', 'Lisa punkt', 'Peata']) {
					expect(button(name).elements()).toHaveLength(0);
				}
				swipe(row(), 40);
				await new Promise((done) => setTimeout(done, 50));
				await expect.element(sheet()).toBeVisible();
				await userEvent.keyboard('{Escape}'); // "Tagasi"
				expect([map.recording, map.borderQuestion]).toEqual([true, null]);
				await expect.element(pill()).toBeVisible();
			});

			it('a start question can be hidden: the track goes on, the bar reminds', async () => {
				const { map, fix } = await phone();
				await pickLineTool('GPS-rada');
				fix(near(4));
				await button('Alusta').click();
				await expect.element(button('Pane piirile')).toBeInViewport({ ratio: 1 });
				await expect.element(status()).toHaveTextContent('Salvestan');
				await button('Peida').click();
				await expect.element(sheet()).not.toBeInTheDocument();
				expect(map.borderQuestion?.at).toBe('start');
				await expect.element(status()).toHaveTextContent('Salvestan Algpunkt piirile? ⌃');
				fix([26.001, 58.001]);
				await expect.poll(() => map.linePoints.length).toBe(2);

				await button('Näita kõike').click();
				await button('Pane piirile').click();
				expect(map.linePoints[0][1]).toBeCloseTo(58, 6);
				await expect.element(sheet()).not.toBeInTheDocument();
			});

			it('another tool while a track records asks in the sheet, from the pill too', async () => {
				const { map, fix } = await track();
				fix([26.001, 58.0011]);
				await expect.element(status()).toHaveTextContent('11 m');
				swipe(row(), 40);
				await button('Mõõda pindala').click();
				await expect.element(status()).toHaveTextContent('Rada on pooleli');
				await expect.element(button('Lõpeta rada')).toBeInViewport({ ratio: 1 });
				expect(button('Peida').elements()).toHaveLength(0);
				await button('Tagasi').click();
				await expect.element(sheet()).not.toBeInTheDocument();
				expect(map.recording).toBe(true);
				await expect.element(button('Peata')).toBeVisible();
			});

			it("the side choice opens the sheet; the chosen side's area closes it", async () => {
				const { map } = await phone();
				await button('Mõõda pindala').click();
				const ring = [
					[26, 58],
					[26.002, 58],
					[26.002, 58.002],
					[26, 58.002],
					[26, 58]
				].map((corner) => fromLonLat(corner));
				const outline = { key: 'u', name: 'katastriüksus', area: 1, ring } as unknown as Outline;
				const on = (edge: number, fraction: number) => [{ key: 'u', edge, fraction }];
				map.addAreaPoint([26.0005, 58], on(0, 0.25), [outline]);
				map.addAreaPoint([26.001, 58.001]);
				map.addAreaPoint([26.0015, 58], on(0, 0.75), [outline]);
				expect(map.areaChoice).not.toBeNull();
				await expect.element(status()).toHaveTextContent('Ala · 3 punkti Vali pool');
				await expect.element(page.getByRole('button', { name: /^Pool 1/ })).toBeVisible();
				expect(button('Peida').elements()).toHaveLength(0);
				map.chooseSide(0);
				await expect.element(sheet()).not.toBeInTheDocument();
				await expect.element(status()).toHaveTextContent('Puuduta esimest nurka.');
			});

			it('closing the sheet answers "Loobu rajast?" with "Tagasi"', async () => {
				const { map } = await track();
				await button('Näita kõike').click();
				await button('Katkesta').click();
				await expect.element(page.getByText('Loobu rajast?')).toBeVisible();
				await button('Peida').click();
				await button('Näita kõike').click();
				await expect.element(button('Katkesta')).toBeVisible();
				expect(map.recording).toBe(true);
				await button('Katkesta').click();
				await button('Loobu').click();
				expect(map.recording).toBe(false);
			});

			describe('the visible map (spec 16 §8)', () => {
				/** Web Mercator metres per pixel at zoom 17, where a small unit is fitted. */
				const METERS_PER_PIXEL = 156543.03392804097 / 2 ** 17;
				/** The middle of `unitMap`'s unit. */
				const MIDDLE: LonLat = [26.001, 58.001];

				/** The middle of the map above the bar or the sheet (region pixels). */
				function visibleMiddle() {
					const { width, height } = box(region());
					const bar = measuringPart().elements()[0]?.getBoundingClientRect().height ?? 0;
					return { x: width / 2, y: (height - bar) / 2 };
				}

				/** Where `point` is (region pixels) with the unit fitted into the visible part. */
				function fitted(point: LonLat) {
					const { x, y } = visibleMiddle();
					const [a, b] = [fromLonLat(point), fromLonLat(MIDDLE)];
					return {
						x: x + (a[0] - b[0]) / METERS_PER_PIXEL,
						y: y - (a[1] - b[1]) / METERS_PER_PIXEL
					};
				}

				/** The middle of the blue dot on the screen (region pixels); null when it isn't there. */
				function dot(): { x: number; y: number } | null {
					const canvas = region()
						.element()
						.querySelector<HTMLCanvasElement>('.position-layer canvas');
					if (!canvas?.width) return null;
					const { width, height, data } = canvas
						.getContext('2d')!
						.getImageData(0, 0, canvas.width, canvas.height);
					let [n, sumX, sumY] = [0, 0, 0];
					for (let i = 0; i < data.length; i += 4) {
						if (data[i + 3] < 250 || Math.abs(data[i] - 0x25) > 2 || data[i + 2] < 0xe8) continue;
						n++;
						sumX += (i / 4) % width;
						sumY += Math.floor(i / 4 / width);
					}
					const rect = canvas.getBoundingClientRect();
					const mapBox = box(region());
					return n < 20
						? null
						: {
								x: rect.left - mapBox.left + ((sumX / n + 0.5) * rect.width) / width,
								y: rect.top - mapBox.top + ((sumY / n + 0.5) * rect.height) / height
							};
				}

				/** How far (px) the dot is from the middle of the visible map. */
				function offCentre(): number {
					const [at, middle] = [dot(), visibleMiddle()];
					return at ? Math.hypot(at.x - middle.x, at.y - middle.y) : Infinity;
				}

				const slid = () =>
					expect.poll(() => measuringPart().element().getAnimations().length).toBe(0);
				const sheetOpen = async () => {
					await expect.element(sheet()).toBeVisible();
					await expect.poll(() => sheet().element().getAnimations().length).toBe(0);
				};

				it('following keeps the dot in the middle above the bar, the sheet and the pill', async () => {
					const { map, fix } = await track();
					await expect.poll(offCentre).toBeLessThan(1.5);
					const above = dot()!.y;
					expect(above).toBeLessThan(box(region()).height / 2 - 30);

					await button('Näita kõike').click();
					await sheetOpen();
					await expect.poll(offCentre).toBeLessThan(1.5);
					expect(dot()!.y).toBeLessThan(above - 50);
					fix([26.0011, 58.0012]);
					await new Promise((done) => setTimeout(done, 400)); // a new fix is animated to
					expect(offCentre()).toBeLessThan(1.5);

					// The map moves with the sheet: no animation of its own that lags behind it.
					await button('Peida').click();
					while (sheet().elements().length > 0) await new Promise(requestAnimationFrame);
					for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
					expect(offCentre()).toBeLessThan(1.5);

					swipe(row(), 40);
					await expect.element(measuringPart()).not.toBeInTheDocument();
					await expect.poll(offCentre).toBeLessThan(1.5);
					expect(Math.abs(dot()!.y - box(region()).height / 2)).toBeLessThan(1.5);
					await pill().click();
					await slid();
					await expect.poll(offCentre).toBeLessThan(1.5);
					expect(map.recording).toBe(true);
				});

				it('after a pan the map stays where it is when the sheet opens', async () => {
					const { fix } = await phone();
					await myPosition().click();
					fix(MIDDLE);
					await expect.poll(offCentre).toBeLessThan(1.5);
					// In steps: OpenLayers pans from the second move on.
					const viewport = region().element().querySelector('.ol-viewport')!;
					const { left, top } = box(region());
					for (let i = 0; i <= 6; i++) {
						const type = i === 0 ? 'pointerdown' : i === 6 ? 'pointerup' : 'pointermove';
						const common = { bubbles: true, pointerId: 5, isPrimary: true, pointerType: 'touch' };
						viewport.dispatchEvent(
							new PointerEvent(type, {
								...common,
								button: type === 'pointermove' ? -1 : 0,
								buttons: type === 'pointerup' ? 0 : 1,
								clientX: left + 200 - i * 8,
								clientY: top + 200 - i * 12
							})
						);
						await new Promise(requestAnimationFrame);
					}
					await expect.element(myPosition()).toHaveAttribute('title', 'Too asukoht keskele');
					await new Promise((done) => setTimeout(done, 700)); // the throw after the drag ends
					const before = dot()!;
					expect(offCentre()).toBeGreaterThan(30);
					await button('Mõõda pindala').click();
					await button('Näita kõike').click();
					await sheetOpen();
					await new Promise((done) => setTimeout(done, 100));
					const after = dot()!;
					expect(Math.hypot(after.x - before.x, after.y - before.y)).toBeLessThan(1.5);
				});

				it('opens with the unit fitted above a bar that is there from the start', async () => {
					const map = unitMap();
					map.setTool('measure');
					await panel(map);
					const at = visibleMiddle();
					expect(at.y).toBeLessThan(box(region()).height / 2 - 30);
					await region().click({ position: at });
					await expect.poll(() => map.linePoints.length).toBe(1);
					expect(map.linePoints[0][0]).toBeCloseTo(MIDDLE[0], 4);
					expect(map.linePoints[0][1]).toBeCloseTo(MIDDLE[1], 4);
				});

				it('a first fix under the bar is not in view: the map does not follow it', async () => {
					for (const [dy, title] of [
						[-20, 'Too asukoht keskele'],
						[20, 'Peida minu asukoht']
					] as const) {
						const { gps, fix } = fakeGps();
						const map = unitMap();
						map.setTool('measure');
						const screen = await panel(map, () => {}, undefined, gps);
						gps.want('map', true); // turned on elsewhere: "ifVisible"
						await expect.element(myPosition()).toHaveAttribute('aria-pressed', 'true');
						// `dy` px above the bar's top edge.
						const south = (visibleMiddle().y - dy) * METERS_PER_PIXEL;
						const metersPerDegree = fromLonLat([26, 58.0001])[1] - fromLonLat([26, 58])[1];
						fix([MIDDLE[0], MIDDLE[1] - (south / metersPerDegree) * 0.0001]);
						await expect.element(myPosition()).toHaveAttribute('title', title);
						screen.unmount();
					}
				});

				it('a popup opened near the bar ends up above the tools; the sheet closes for it', async () => {
					const map = unitMap();
					const [high, low]: LonLat[] = [
						[26.0018, 58.0019],
						[26.0018, 57.9991]
					];
					for (const point of [high, low]) {
						map.placeNote(point);
						map.saveDraftNote('kuivenduskraav');
					}
					map.setTool('measure');
					await panel(map);
					const popup = () => page.getByRole('dialog', { name: 'Märge', exact: true });
					const [first, second] = [fitted(high), fitted(low)];

					await button('Näita kõike').click();
					await sheetOpen();
					await region().click({ position: { x: first.x, y: first.y - 20 } });
					await expect.element(popup()).toBeVisible();
					await expect.element(sheet()).not.toBeInTheDocument();
					await expect.poll(() => box(popup()).right).toBeCloseTo(box(region()).right - 16, 0);

					await popup().getByRole('button', { name: 'Sulge' }).click();
					await expect.element(popup()).not.toBeInTheDocument();
					// The first popup moved the map to the left: half its width and the margin.
					// Longer than a double click, which OpenLayers would take the two taps for.
					await new Promise((done) => setTimeout(done, 400));
					const x = box(region()).width - 16 - 128;
					await region().click({ position: { x, y: second.y - 20 } });
					await expect.element(popup()).toBeVisible();
					await expect.poll(() => box(popup()).bottom).toBeCloseTo(box(tools()).top - 16, 0);
				});

				it('no popup opens while a question must be answered', async () => {
					const { map, fix } = await phone();
					const pin: LonLat = [26.001, 58.0014];
					map.placeNote(pin);
					map.saveDraftNote('kuivenduskraav');
					await pickLineTool('GPS-rada');
					fix(MIDDLE);
					await button('Alusta').click();
					await button('Mõõda pindala').click();
					await expect.element(button('Lõpeta rada')).toBeVisible();
					await sheetOpen();
					await new Promise((done) => setTimeout(done, 400));
					const { x, y } = fitted(pin);
					const popup = page.getByRole('dialog', { name: 'Märge', exact: true });
					await region().click({ position: { x, y: y - 20 } });
					await new Promise((done) => setTimeout(done, 400));
					expect(popup.elements()).toHaveLength(0);
					expect([map.toolSwitch, map.linePoints.length]).toEqual(['area', 1]);

					await button('Tagasi').click();
					await expect.element(sheet()).not.toBeInTheDocument();
					const at = fitted(pin);
					await region().click({ position: { x: at.x, y: at.y - 20 } });
					await expect.element(popup).toBeVisible();
				});

				it('the sheet opening does not stop the zoom to the position', async () => {
					const { gps, fix } = fakeGps();
					const map = new MapState(noStands, noStands, nothingNear);
					const far = collection(square(24, 57.9, { n: 1 }), square(27, 59, { n: 2 }));
					map.apply(event('matches', 'otsing:Kõnnu|', far)); // all of Estonia
					await panel(map, () => {}, undefined, gps);
					await pickLineTool('GPS-rada');
					fix(MIDDLE); // 300 ms to there
					await button('Näita kõike').click();
					await sheetOpen();
					await new Promise((done) => setTimeout(done, 400));
					expect(offCentre()).toBeLessThan(1.5);
					const { x, y } = visibleMiddle();
					await region().click({ position: { x: x + 100, y } });
					await expect.poll(() => map.linePoints.length).toBe(1);
					const meters = fromLonLat(map.linePoints[0])[0] - fromLonLat(MIDDLE)[0];
					expect(meters / 100).toBeCloseTo(METERS_PER_PIXEL, 1);
				});

				it('the side choice fits the area above the sheet and holds the map', async () => {
					const { map, fix } = await phone();
					await myPosition().click();
					fix([26.02, 58.02]); // the area is far out of view
					await expect.poll(offCentre).toBeLessThan(1.5);
					await button('Mõõda pindala').click();
					const ring = [
						[26, 58],
						[26.002, 58],
						[26.002, 58.002],
						[26, 58.002],
						[26, 58]
					].map((corner) => fromLonLat(corner));
					const outline = { key: 'u', name: 'katastriüksus', area: 1, ring } as unknown as Outline;
					const on = (edge: number, fraction: number) => [{ key: 'u', edge, fraction }];
					map.addAreaPoint([26.0005, 58], on(0, 0.25), [outline]);
					map.addAreaPoint([26.001, 58.001]);
					fix([26.001, 58.0002]); // walked there, inside the smaller side
					await new Promise((done) => setTimeout(done, 400));
					expect(offCentre()).toBeLessThan(1.5);
					map.addAreaPoint([26.0015, 58], on(0, 0.75), [outline]);
					expect(map.areaChoice).not.toBeNull();
					await sheetOpen();
					// The smaller side (58 to 58.001) in the middle: the dot is below it, above the sheet.
					const { y } = visibleMiddle();
					await expect.poll(() => (dot()?.y ?? 0) - y).toBeGreaterThan(20);
					expect(dot()!.y).toBeLessThan(2 * y);
					fix([26.001, 58.0002]); // held while choosing
					await new Promise((done) => setTimeout(done, 400));
					expect(dot()!.y - y).toBeGreaterThan(20);
					map.chooseSide(0);
					await expect.element(sheet()).not.toBeInTheDocument();
					await expect.poll(offCentre).toBeLessThan(1.5);
				});
			});
		});
	});
});
