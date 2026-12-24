import { fromLonLat } from 'ol/proj';
import { describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import type { FeatureCollection } from '#lib/chat/types.js';
import { GpsTracker } from '#lib/map/gps.svelte.js';
import { distanceMeters, MAX_MEASUREMENTS, outlinesOf, type LonLat } from '#lib/map/measure.js';
import { MapState, type MapTool } from '#lib/map/state.svelte.js';
import { borderCandidates } from '#lib/map/track.js';
import type { ScreenLock, ScreenLockKind } from '#lib/map/wake.js';
import GpsControls from './GpsControls.svelte';
// The app's styles: the button's height comes from them.
import '../../routes/layout.css';

const A = '21401:001:0123';
const START: LonLat = [26.7, 58.38];
const M_PER_DEG = (6371008.8 * Math.PI) / 180;

/** `START` moved `east` and `north` metres. */
function at(east: number, north: number): LonLat {
	const cos = Math.cos((START[1] * Math.PI) / 180);
	return [START[0] + east / (M_PER_DEG * cos), START[1] + north / M_PER_DEG];
}

/** A 200 m unit from `START`, as the panel's outlines. */
const unit = outlinesOf(
	{ kind: 'unit', cadastralId: A },
	{
		type: 'Polygon',
		coordinates: [
			[at(0, 0), at(200, 0), at(200, 200), at(0, 200), at(0, 0)].map((c) => fromLonLat(c))
		]
	}
);

/** A geolocation whose fixes and errors the test pushes. */
function fakeGeolocation() {
	let success: PositionCallback | null = null;
	let failure: PositionErrorCallback | null = null;
	const geolocation = {
		watchPosition: vi.fn((ok: PositionCallback, error?: PositionErrorCallback | null) => {
			success = ok;
			failure = error ?? null;
			return 1;
		}),
		clearWatch: vi.fn(() => {
			success = null;
		})
	};
	return {
		geolocation,
		fix(accuracy: number, point: LonLat = at(100, 100)) {
			success?.({
				coords: { longitude: point[0], latitude: point[1], accuracy }
			} as GeolocationPosition);
		},
		error(code: number) {
			failure?.({ code } as GeolocationPositionError);
		}
	};
}

/** A screen lock that ends up as `kind` when asked. */
function fakeLock(kind: ScreenLockKind): ScreenLock {
	const lock: ScreenLock = {
		kind: 'none',
		onchange: null,
		async acquire() {
			(lock as { kind: ScreenLockKind }).kind = kind;
			lock.onchange?.(kind);
			return kind !== 'none';
		},
		release() {}
	};
	return lock;
}

interface Setup {
	tool?: MapTool;
	secure?: boolean;
	supported?: boolean;
	lock?: ScreenLockKind;
	/** GPS mode on, as if the toggle had been pressed. */
	on?: boolean;
	busy?: boolean;
}

function setup(options: Setup = {}) {
	const geo = fakeGeolocation();
	let time = 1_000_000;
	const gps = new GpsTracker({
		geolocation: options.supported === false ? null : geo.geolocation,
		secure: options.secure ?? true,
		screenLock: fakeLock(options.lock ?? 'native'),
		now: () => time
	});
	const map = new MapState(
		async () => ({ type: 'FeatureCollection', features: [] }) as FeatureCollection,
		undefined,
		{ unit: () => new Promise(() => {}), notifications: () => new Promise(() => {}) }
	);
	map.setBorderFinder((point) => borderCandidates(point, unit));
	const tool = options.tool ?? 'path';
	if (tool === 'measure' || tool === 'path') map.chooseLineTool(tool);
	else map.setTool(tool);
	if (options.on) {
		map.gpsMode = true;
		gps.want('measure', true);
	}
	const ontap = vi.fn((point: LonLat) => map.addLinePoint(point, { gps: true }));
	const onanswer = vi.fn();
	const onstart = vi.fn();
	const { busy } = options;
	const screen = render(GpsControls, {
		props: { gps, map, ontap, onanswer, onstart, busy, now: () => time }
	});
	return {
		screen,
		gps,
		map,
		geo,
		ontap,
		onanswer,
		onstart,
		advance: (ms: number) => (time += ms)
	};
}

const gpsButton = () => page.getByRole('button', { name: 'GPS' });
const tapButton = () => page.getByRole('button', { name: 'Lisa punkt' });

describe('GpsControls', () => {
	it('"GPS" turns GPS mode and the position on', async () => {
		const { gps, map, geo } = setup();
		await expect.element(gpsButton()).toHaveAttribute('aria-pressed', 'false');
		await expect.element(gpsButton()).toHaveAttribute('title', 'Punktid asukohast');
		await gpsButton().click();
		expect(map.gpsMode).toBe(true);
		expect(gps.wants('measure')).toBe(true);
		expect(gps.wants('map')).toBe(true); // the dot too
		expect(geo.geolocation.watchPosition).toHaveBeenCalledOnce();
		await expect.element(gpsButton()).toHaveAttribute('aria-pressed', 'true');

		await gpsButton().click();
		expect(map.gpsMode).toBe(false);
		expect(gps.wants('measure')).toBe(false);
	});

	it('is hidden without geolocation and disabled in an insecure context', async () => {
		const { screen } = setup({ supported: false });
		await expect.element(gpsButton()).not.toBeInTheDocument();
		screen.unmount();

		setup({ secure: false });
		await expect.element(gpsButton()).toBeDisabled();
		await expect
			.element(gpsButton())
			.toHaveAttribute('title', 'Asukoht vajab turvalist (HTTPS) ühendust.');
	});

	it('shows the status lines of spec 15 §6.2', async () => {
		const { geo, advance } = setup({ on: true });
		await expect.element(page.getByText('Otsin asukohta…')).toBeInTheDocument();

		geo.fix(6.4);
		await expect.element(page.getByText('Täpsus ±6 m', { exact: true })).toBeInTheDocument();

		geo.fix(35);
		const poor = page.getByText('Täpsus ±35 m. Oota, kuni täpsus paraneb.');
		await expect.element(poor).toBeInTheDocument();
		await expect.element(poor).toHaveClass(/text-amber-700/);

		geo.fix(6);
		advance(10_001); // no new fix for 10 s; the box looks again within a second
		await expect
			.element(page.getByText('Asukoht puudub. Oota…'), { timeout: 3000 })
			.toBeInTheDocument();

		geo.error(2); // POSITION_UNAVAILABLE
		await expect.element(page.getByText('Asukohta ei õnnestu leida.')).toBeInTheDocument();

		geo.error(1); // PERMISSION_DENIED
		await expect
			.element(page.getByText('Asukoha luba puudub. Luba see brauseri seadetes.'))
			.toBeInTheDocument();
	});

	it("says to keep the screen on only when it can't be kept on", async () => {
		const kept = setup({ on: true });
		kept.geo.fix(6);
		await expect.element(page.getByText('Täpsus ±6 m', { exact: true })).toBeInTheDocument();
		await expect.element(page.getByText(/Hoia ekraan sees/)).not.toBeInTheDocument();
		kept.screen.unmount();

		const none = setup({ on: true, lock: 'none' });
		none.geo.fix(6);
		await expect.element(page.getByText('Hoia ekraan sees, muidu GPS peatub.')).toBeInTheDocument();
	});

	it('"Lisa punkt" adds a point at a good fix, and is disabled for a poor one', async () => {
		const { geo, ontap, map } = setup({ on: true });
		await expect.element(tapButton()).not.toBeInTheDocument(); // no fix yet
		geo.fix(30, at(50, 50));
		await expect.element(tapButton()).toBeDisabled();
		await expect.element(tapButton()).toHaveAttribute('title', 'Ootan täpset asukohta.');

		geo.fix(8, at(60, 60));
		await expect.element(tapButton()).toBeEnabled();
		await tapButton().click();
		expect(ontap).toHaveBeenCalledWith(at(60, 60));
		expect(map.linePoints).toEqual([at(60, 60)]);
		expect(tapButton().element().getBoundingClientRect().height).toBeGreaterThanOrEqual(48);
	});

	it('offers "Punktid" / "Rada" only in the multi-point line tool', async () => {
		const path = setup({ on: true, tool: 'path' });
		await expect.element(page.getByRole('button', { name: 'Rada' })).toBeInTheDocument();
		path.screen.unmount();

		const measure = setup({ on: true, tool: 'measure' });
		await expect.element(gpsButton()).toBeInTheDocument();
		await expect.element(page.getByRole('button', { name: 'Rada' })).not.toBeInTheDocument();
		measure.screen.unmount();

		setup({ on: true, tool: 'area' });
		await expect.element(gpsButton()).toBeInTheDocument();
		await expect.element(page.getByRole('button', { name: 'Rada' })).not.toBeInTheDocument();
	});

	it('records a track: "Alusta" → "Peata" → "Jätka", "Lisa punkt" once it records', async () => {
		const { geo, map, onstart } = setup({ on: true });
		await page.getByRole('button', { name: 'Rada' }).click();
		expect(map.gpsTrack).toBe(true);
		const alusta = page.getByRole('button', { name: 'Alusta' });
		await expect.element(alusta).toBeDisabled(); // no fix yet

		geo.fix(6, at(100, 100));
		await expect.element(alusta).toBeEnabled();
		await expect.element(tapButton()).not.toBeInTheDocument(); // one main button
		expect(alusta.element().getBoundingClientRect().height).toBeGreaterThanOrEqual(48);
		expect(onstart).not.toHaveBeenCalled();
		await alusta.click();
		expect(map.recording).toBe(true);
		expect(onstart).toHaveBeenCalledOnce();
		await expect.element(alusta).not.toBeInTheDocument();
		expect(map.linePoints).toEqual([at(100, 100)]);
		// Not switched to taps while recording.
		await expect.element(page.getByRole('button', { name: 'Rada' })).not.toBeInTheDocument();

		const peata = page.getByRole('button', { name: 'Peata' });
		await expect.element(peata).toBeInTheDocument();
		await expect.element(tapButton()).toBeEnabled();
		await peata.click();
		expect(map.paused).toBe(true);
		await expect.element(page.getByText('Peatatud. Uusi punkte ei lisata.')).toBeInTheDocument();
		await expect.element(tapButton()).toBeEnabled(); // manual points also while paused

		await page.getByRole('button', { name: 'Jätka' }).click();
		expect(map.paused).toBe(false);
		await expect.element(peata).toBeInTheDocument();
	});

	it('"GPS" is locked on while a track records or is paused', async () => {
		const { geo, map, gps } = setup({ on: true });
		map.gpsTrack = true;
		geo.fix(6);
		await expect.element(gpsButton()).toBeEnabled();
		await page.getByRole('button', { name: 'Alusta' }).click();
		await expect.element(gpsButton()).toBeDisabled();
		await expect.element(gpsButton()).toHaveAttribute('title', 'Lõpeta rada enne.');
		await expect.element(gpsButton()).toHaveAttribute('aria-pressed', 'true');
		await page.getByRole('button', { name: 'Peata' }).click();
		await expect.element(gpsButton()).toBeDisabled();

		geo.fix(6, at(100, 120));
		map.resumeTrack();
		map.addTrackFix(at(100, 120));
		map.finishLine();
		await expect.element(gpsButton()).toBeEnabled();
		await expect.element(gpsButton()).toHaveAttribute('title', 'Punktid asukohast');
		await gpsButton().click();
		expect(map.gpsMode).toBe(false);
		expect(gps.wants('measure')).toBe(false);
	});

	it('"Alusta" says why it waits, under it and as its title', async () => {
		const { geo, map } = setup({ on: true });
		map.gpsTrack = true;
		const alusta = page.getByRole('button', { name: 'Alusta' });
		async function waits(reason: string) {
			await expect.element(alusta).toBeDisabled();
			await expect.element(alusta).toHaveAttribute('title', reason);
			await expect.element(page.getByText(reason, { exact: true })).toBeVisible();
		}
		await waits('Ootan täpset asukohta.'); // no fix yet
		geo.fix(35);
		await waits('Ootan täpset asukohta.');
		geo.error(2); // POSITION_UNAVAILABLE
		await waits('Asukohta ei leia.');

		geo.fix(6);
		await expect.element(alusta).toBeEnabled();
		await expect.element(alusta).toHaveAttribute('title', 'Alusta rada sinu asukohast');
		await expect.element(page.getByText('Ootan täpset asukohta.')).not.toBeInTheDocument();

		for (let i = 0; i < MAX_MEASUREMENTS; i++) {
			map.addLinePoint(at(100, 100));
			map.addLinePoint(at(100, 110 + i));
			map.finishLine();
		}
		await waits('Rohkem mõõtmisi ei mahu.');

		geo.error(1); // PERMISSION_DENIED
		await waits('Asukoha luba puudub.');
	});

	it('"Alusta" waits for an answer that streams', async () => {
		const { geo, map } = setup({ on: true, busy: true });
		map.gpsTrack = true;
		geo.fix(6);
		await expect.element(page.getByText('Ootan vastust.')).toBeVisible();
		await expect.element(page.getByRole('button', { name: 'Alusta' })).toBeDisabled();
	});

	it('asks the border question: the list, the choice and the buttons', async () => {
		const { map, onanswer } = setup({ on: true, tool: 'measure' });
		map.addLinePoint(at(7, 150), { gps: true });
		await expect.element(page.getByText('Algpunkt on piirist 7 m kaugusel.')).toBeInTheDocument();
		const radio = page.getByRole('radio', { name: `Katastriüksus ${A} · 7 m` });
		await expect.element(radio).toBeChecked();
		await expect.element(page.getByRole('button', { name: 'Tagasi' })).not.toBeInTheDocument();

		await page.getByRole('button', { name: 'Pane piirile' }).click();
		expect(onanswer).toHaveBeenCalledWith(true);
		expect(map.borderQuestion).toBeNull();
		expect(distanceMeters(map.linePoints[0], at(0, 150))).toBeLessThan(0.01);
		await expect.element(page.getByText(/Algpunkt on piirist/)).not.toBeInTheDocument();

		// The end of the straight line, near the north edge: "Tagasi" too.
		map.addLinePoint(at(100, 190), { gps: true });
		await expect
			.element(page.getByText('Lõpp-punkt on piirist 10 m kaugusel.'))
			.toBeInTheDocument();
		await expect.element(tapButton()).not.toBeInTheDocument(); // no fix in this test
		await page.getByRole('button', { name: 'Tagasi' }).click();
		expect(map.borderQuestion).toBeNull();
		expect(map.measurements).toEqual([]);

		map.addLinePoint(at(100, 190), { gps: true });
		await page.getByRole('button', { name: 'Jäta siia' }).click();
		expect(map.measurements[0].points.at(-1)).toEqual(at(100, 190));
	});

	it('switches the outline the point goes onto', async () => {
		const stand = outlinesOf(
			{ kind: 'stand', cadastralId: A, stand: '14' },
			{
				type: 'Polygon',
				coordinates: [
					[at(0, 0), at(50, 0), at(50, 100), at(0, 100), at(0, 0)].map((c) => fromLonLat(c))
				]
			}
		);
		const { map } = setup({ on: true, tool: 'measure' });
		map.setBorderFinder((point) => borderCandidates(point, [...unit, ...stand]));
		map.addLinePoint(at(9, 98), { gps: true });
		const standRow = page.getByRole('radio', { name: 'Eraldis 14 · 2 m' });
		const unitRow = page.getByRole('radio', { name: `Katastriüksus ${A} · 9 m` });
		await expect.element(standRow).toBeChecked();
		await unitRow.click();
		await expect.element(unitRow).toBeChecked();
		expect(map.borderQuestion!.chosen.name).toBe(`katastriüksus ${A}`);
		await page.getByRole('button', { name: 'Pane piirile' }).click();
		expect(distanceMeters(map.linePoints[0], at(0, 98))).toBeLessThan(0.01);
	});

	it('blocks "Lisa punkt" while an end question is open', async () => {
		const { geo, map } = setup({ on: true, tool: 'measure' });
		geo.fix(6, at(100, 100));
		await tapButton().click();
		map.addLinePoint(at(100, 190), { gps: true });
		await expect.element(tapButton()).toBeDisabled();
		await expect.element(tapButton()).toHaveAttribute('title', 'Vasta enne piiri küsimusele.');
	});
});
