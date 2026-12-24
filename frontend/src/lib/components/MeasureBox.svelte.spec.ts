import { describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import type { FeatureCollection } from '#lib/chat/types.js';
import { GpsTracker } from '#lib/map/gps.svelte.js';
import type { LonLat } from '#lib/map/measure.js';
import { MapState, type BorderQuestion, type MapTool } from '#lib/map/state.svelte.js';
import MeasureBox from './MeasureBox.svelte';
// The app's styles: the heights come from them.
import '../../routes/layout.css';

const P: LonLat[] = [
	[26, 58],
	[26, 58.001],
	[26.002, 58.001],
	[26.002, 58]
];

function setup({ touch = true, tool = 'path' }: { touch?: boolean; tool?: MapTool } = {}) {
	let success: PositionCallback | null = null;
	const gps = new GpsTracker({
		geolocation: {
			watchPosition: (ok) => {
				success = ok;
				return 1;
			},
			clearWatch: () => {}
		},
		secure: true,
		screenLock: { kind: 'none', onchange: null, acquire: async () => true, release() {} }
	});
	const map = new MapState(
		async () => ({ type: 'FeatureCollection', features: [] }) as FeatureCollection,
		undefined,
		{ unit: () => new Promise(() => {}), notifications: () => new Promise(() => {}) }
	);
	map.setTool(tool);
	const calls = {
		ontap: vi.fn(),
		continueDrawing: vi.fn(),
		undoAreaPoint: vi.fn(),
		cancelArea: vi.fn(),
		cancelLine: vi.fn(),
		keepRecording: vi.fn()
	};
	const props = { map, gps, touch, ...calls };
	const screen = render(MeasureBox, { props });
	return {
		map,
		gps,
		calls,
		props,
		screen,
		/** GPS mode on, with a fix. */
		position(accuracy = 6) {
			map.setGpsMode(true);
			gps.want('measure', true);
			success?.({
				coords: { longitude: 26.001, latitude: 58, accuracy }
			} as GeolocationPosition);
		}
	};
}

const button = (name: string) => page.getByRole('button', { name, exact: true });
const height = (locator: { element(): Element }) =>
	locator.element().getBoundingClientRect().height;

/** Every button of the box and every row with a radio button or checkbox. */
function lowest(): number {
	const targets = [...document.querySelectorAll('button, label, select')];
	expect(targets.length).toBeGreaterThan(0);
	return Math.min(...targets.map((target) => target.getBoundingClientRect().height));
}

describe('MeasureBox with `touch`', () => {
	it('says "Puuduta" and no Enter; the wide box "Klõpsa"', async () => {
		const { map, screen } = setup();
		await expect.element(page.getByText('Puuduta kaardil joone esimest punkti.')).toBeVisible();
		map.addLinePoint(P[0]);
		await expect.element(page.getByText('Puuduta järgmist punkti.')).toBeVisible();
		map.addLinePoint(P[1]);
		await expect
			.element(page.getByText('Puuduta järgmist punkti. Lõpeta viimasel punktil.', { exact: true }))
			.toBeVisible();
		for (const [tool, hint] of [
			['measure', 'Puuduta kaardil alguspunkti.'],
			['area', 'Puuduta kaardil ala esimest punkti.'],
			['note', 'Puuduta kaardil kohta, kuhu märge lisada.']
		] as const) {
			map.setTool(tool);
			await expect.element(page.getByText(hint)).toBeVisible();
		}
		screen.unmount();

		const wide = setup({ touch: false });
		wide.map.addLinePoint(P[0]);
		wide.map.addLinePoint(P[1]);
		await expect
			.element(page.getByText('Klõpsa järgmist punkti. Lõpeta viimasel punktil või Enteriga.'))
			.toBeVisible();
	});

	it("leaves out what the bar's row shows while a line is drawn", async () => {
		const { map, calls, position, screen } = setup();
		map.addLinePoint(P[0]);
		map.addLinePoint(P[1]);
		position();
		await expect.element(button('Punktid')).toBeVisible();
		await expect.element(button('Võta tagasi')).toBeVisible();
		for (const name of ['Lõpeta', 'Lisa punkt']) {
			await expect.element(button(name)).not.toBeInTheDocument();
		}
		await expect.element(page.getByText('Kokku:')).not.toBeInTheDocument();
		await expect.element(page.getByText(/Täpsus/)).not.toBeInTheDocument();
		await button('Katkesta').click();
		expect(calls.cancelLine).toHaveBeenCalledOnce();

		position(35); // a poor fix still says so in full
		await expect.element(page.getByText('Täpsus ±35 m. Oota, kuni täpsus paraneb.')).toBeVisible();
		screen.unmount();

		const wide = setup({ touch: false });
		wide.map.addLinePoint(P[0]);
		wide.map.addLinePoint(P[1]);
		wide.position();
		await expect.element(button('Lõpeta')).toBeVisible();
		await expect.element(button('Lisa punkt')).toBeVisible();
		await expect.element(page.getByText('Kokku:')).toBeVisible();
		await expect.element(page.getByText('Täpsus ±6 m')).toBeVisible();
	});

	it("leaves out the track's buttons, not that it is paused", async () => {
		const { map, position } = setup();
		map.startTrackMode();
		position();
		await expect.element(page.getByText(/^Rada pole alustatud/)).toBeVisible();
		await expect.element(button('Alusta')).not.toBeInTheDocument();
		map.startTrack(P[0]);
		await expect.element(button('Katkesta')).toBeVisible();
		await expect.element(button('Peata')).not.toBeInTheDocument();
		map.pauseTrack();
		await expect.element(page.getByText('Peatatud. Uusi punkte ei lisata.')).toBeVisible();
		await expect.element(button('Jätka')).not.toBeInTheDocument();
	});

	it('has buttons and rows of at least 40 px', async () => {
		const { map, position } = setup();
		for (const [a, b] of [
			[P[0], P[1]],
			[P[1], P[2]]
		]) {
			map.addLinePoint(a);
			map.addLinePoint(b);
			map.finishLine();
		}
		map.addLinePoint(P[0]);
		position();
		await expect.element(button('Eemalda kõik')).toBeVisible();
		await expect.element(button('Rada')).toBeVisible();
		await expect.element(button('Katkesta')).toHaveClass('text-red-700!');
		await expect.poll(lowest).toBeGreaterThanOrEqual(40);
		const remove = button('Eemalda mõõtmine 1').element().getBoundingClientRect();
		expect([remove.width, remove.height]).toEqual([40, 40]);

		map.setTool('area');
		map.addAreaPoint(P[0]);
		await expect.element(button('Katkesta')).toBeVisible();
		await expect.poll(lowest).toBeGreaterThanOrEqual(40);
	});

	it("has a question's buttons of 44 px", async () => {
		const { map, screen, props } = setup();
		map.startTrack(P[0]);
		map.addTrackFix(P[1]);
		map.chooseTool('area');
		for (const name of ['Lõpeta rada', 'Katkesta rada', 'Tagasi']) {
			await expect.element(button(name)).toBeVisible();
			expect(height(button(name))).toBeGreaterThanOrEqual(44);
		}
		map.keepTrack();
		const candidate = { key: 'a', name: 'kinnistu', distance: 6, point: P[0] };
		map.borderQuestion = {
			at: 'end',
			point: P[1],
			candidates: [candidate],
			chosen: candidate
		} as unknown as BorderQuestion;
		for (const name of ['Pane piirile', 'Jäta siia', 'Tagasi']) {
			await expect.element(button(name)).toBeVisible();
			expect(height(button(name))).toBeGreaterThanOrEqual(44);
		}
		expect(lowest()).toBeGreaterThanOrEqual(40); // the outlines' rows
		map.closeBorderQuestion();

		await screen.rerender({ ...props, discardAsked: true });
		await expect.element(button('Tagasi')).toHaveFocus();
		for (const name of ['Loobu', 'Tagasi']) {
			expect(height(button(name))).toBeGreaterThanOrEqual(44);
		}
		await button('Tagasi').click();
		expect(props.keepRecording).toHaveBeenCalledOnce();
	});
});
