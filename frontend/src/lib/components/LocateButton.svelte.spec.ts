import { tick } from 'svelte';
import { describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import type { NearUnit, UnitsNear } from '#lib/map/api.js';
import { GpsTracker } from '#lib/map/gps.svelte.js';
import type { LonLat } from '#lib/map/measure.js';
import type { ScreenLock } from '#lib/map/wake.js';
import { ApiError } from '#lib/http.js';
import LocateButton from './LocateButton.svelte';

const HERE: LonLat = [24.53, 58.37];

function unit(id: string, extra: Partial<NearUnit> = {}): NearUnit {
	return {
		cadastral_id: id,
		address: 'Kõnnu',
		place: 'Võiste, Häädemeeste vald',
		property_id: '641740',
		area_ha: 12.3,
		inside: false,
		distance_m: 12,
		...extra
	};
}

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
		fix(accuracy: number, point: LonLat = HERE) {
			success?.({
				coords: { longitude: point[0], latitude: point[1], accuracy }
			} as GeolocationPosition);
		},
		error(code: number) {
			failure?.({ code } as GeolocationPositionError);
		}
	};
}

const noLock: ScreenLock = {
	kind: 'none',
	onchange: null,
	acquire: async () => false,
	release: () => {}
};

interface Setup {
	units?: NearUnit[] | Error;
	openOnMap?: (request: { kind: string; cadastralId: string }) => Promise<string | null>;
	secure?: boolean;
	supported?: boolean;
	streaming?: boolean;
	seenPrivacy?: boolean;
}

function setup(options: Setup = {}) {
	const geo = fakeGeolocation();
	const gps = new GpsTracker({
		geolocation: options.supported === false ? null : geo.geolocation,
		secure: options.secure ?? true,
		screenLock: noLock
	});
	const fetchUnitsNear = vi.fn(async (point: LonLat): Promise<UnitsNear> => {
		void point;
		if (options.units instanceof Error) throw options.units;
		return { units: options.units ?? [], fetched_at: '2026-12-21T10:00:00Z' };
	});
	const openOnMap = vi.fn(options.openOnMap ?? (async () => null));
	const chat = { streaming: options.streaming ?? false, loading: false, openOnMap };
	let timeout: (() => void) | null = null;
	const schedule = vi.fn((fn: () => void) => {
		timeout = fn;
		return () => {
			timeout = null;
		};
	});
	const stored = new Map<string, string>();
	if (options.seenPrivacy ?? true) stored.set('sookurg.locatePrivacySeen', '1');
	const storage = {
		getItem: (key: string) => stored.get(key) ?? null,
		setItem: (key: string, value: string) => void stored.set(key, value)
	};
	const screen = render(LocateButton, { props: { gps, chat, fetchUnitsNear, schedule, storage } });
	return {
		screen,
		gps,
		geo,
		fetchUnitsNear,
		openOnMap,
		/** The 15 s have passed. */
		timeUp: () => timeout?.(),
		button: () => screen.getByRole('button', { name: 'Kus ma olen?' }),
		box: () => screen.getByRole('dialog', { name: 'Kus ma olen?' })
	};
}

describe('LocateButton', () => {
	it('is hidden without geolocation', async () => {
		const { screen } = setup({ supported: false });
		await expect
			.element(screen.getByRole('button', { name: 'Kus ma olen?' }))
			.not.toBeInTheDocument();
	});

	it('is disabled in an insecure context, with the title', async () => {
		const { button } = setup({ secure: false });
		await expect.element(button()).toBeDisabled();
		await expect
			.element(button())
			.toHaveAttribute('title', 'Asukoht vajab turvalist (HTTPS) ühendust.');
	});

	it('is disabled while an answer streams', async () => {
		const { button } = setup({ streaming: true });
		await expect.element(button()).toBeDisabled();
	});

	it('waits for a fix within 50 m, showing the accuracy', async () => {
		const t = setup({ units: [unit('A', { inside: true, distance_m: 0 })] });
		await t.button().click();
		expect(t.gps.wants('lookup')).toBe(true);
		await expect.element(t.box()).toHaveTextContent('Otsin asukohta…');

		t.geo.fix(80);
		await expect.element(t.box()).toHaveTextContent('±80 m');
		expect(t.fetchUnitsNear).not.toHaveBeenCalled();

		t.geo.fix(35);
		await expect.element(t.box()).toHaveTextContent('Oled katastriüksusel A');
		expect(t.fetchUnitsNear).toHaveBeenCalledOnce();
		expect(t.fetchUnitsNear.mock.calls[0][0]).toEqual(HERE);
		expect(t.gps.wants('lookup')).toBe(false);
		await expect.element(t.box()).not.toHaveTextContent('ebatäpne');
	});

	it('after 15 s searches with the best fix so far, with the amber line', async () => {
		const t = setup({ units: [unit('A', { inside: true, distance_m: 0 })] });
		await t.button().click();
		// Fixes come seconds apart; each is seen.
		t.geo.fix(120, [24.5, 58.3]);
		await expect.element(t.box()).toHaveTextContent('±120 m');
		t.geo.fix(80, HERE);
		await expect.element(t.box()).toHaveTextContent('±80 m');
		t.geo.fix(95, [24.6, 58.4]);
		await tick();
		await expect.element(t.box()).toHaveTextContent('±80 m');
		t.timeUp();
		await expect.element(t.box()).toHaveTextContent('Asukoht on ebatäpne (±80 m).');
		expect(t.fetchUnitsNear.mock.calls[0][0]).toEqual(HERE);
	});

	it('after 15 s without a fix takes the first one that comes', async () => {
		const t = setup({ units: [] });
		await t.button().click();
		t.timeUp();
		expect(t.fetchUnitsNear).not.toHaveBeenCalled();
		t.geo.fix(150);
		await expect.element(t.box()).toHaveTextContent('Asukoht on ebatäpne (±150 m).');
		expect(t.fetchUnitsNear).toHaveBeenCalledOnce();
	});

	it('inside a unit: its number and details, the property first, nearby units listed', async () => {
		const t = setup({
			units: [
				unit('A', { inside: true, distance_m: 0 }),
				unit('B', { distance_m: 38, address: 'Metsa', property_id: null })
			]
		});
		await t.button().click();
		t.geo.fix(10);
		await expect.element(t.box()).toHaveTextContent('Oled katastriüksusel A');
		await expect
			.element(t.box())
			.toHaveTextContent('Kõnnu, Võiste, Häädemeeste vald, kinnistu 641740');
		await expect.element(t.box()).toHaveTextContent('Lähedal:');
		await expect.element(t.screen.getByRole('button', { name: /^B/ })).toHaveTextContent('38 m');

		const buttons = t.box().getByRole('button', { name: /^Ava/ });
		await expect.element(buttons.nth(0)).toHaveTextContent('Ava kogu kinnistu');
		await expect.element(buttons.nth(1)).toHaveTextContent('Ava katastriüksus');
	});

	it('"Ava kogu kinnistu" opens the property and closes the box', async () => {
		const t = setup({ units: [unit('A', { inside: true, distance_m: 0 })] });
		await t.button().click();
		t.geo.fix(10);
		await t.screen.getByRole('button', { name: 'Ava kogu kinnistu' }).click();
		expect(t.openOnMap).toHaveBeenCalledWith({ kind: 'property', cadastralId: 'A' });
		// The dot on the map, turned on in the tap (spec 15 §8).
		expect(t.gps.wants('map')).toBe(true);
		await expect.element(t.screen.getByRole('dialog')).not.toBeInTheDocument();
	});

	it('a nearby unit without a property number opens as a unit', async () => {
		const t = setup({
			units: [unit('A', { inside: true, distance_m: 0 }), unit('B', { property_id: null })]
		});
		await t.button().click();
		t.geo.fix(10);
		await t.screen.getByRole('button', { name: /^B/ }).click();
		await expect
			.element(t.screen.getByRole('button', { name: /^B/ }))
			.toHaveAttribute('aria-pressed', 'true');
		// Only B's buttons now, and no property button for it.
		await expect
			.element(t.screen.getByRole('button', { name: 'Ava kogu kinnistu' }))
			.not.toBeInTheDocument();
		await t.screen.getByRole('button', { name: 'Ava katastriüksus' }).click();
		expect(t.openOnMap).toHaveBeenCalledWith({ kind: 'unit', cadastralId: 'B' });
	});

	it('not inside any unit: the nearby ones to pick from', async () => {
		const t = setup({ units: [unit('B', { distance_m: 20 }), unit('C', { distance_m: 41 })] });
		await t.button().click();
		t.geo.fix(10);
		await expect.element(t.box()).toHaveTextContent('Sa ei ole üheski katastriüksuses.');
		await expect.element(t.screen.getByRole('button', { name: /^Ava/ })).not.toBeInTheDocument();
		await t.screen.getByRole('button', { name: /^C/ }).click();
		await t.screen.getByRole('button', { name: 'Ava katastriüksus' }).click();
		expect(t.openOnMap).toHaveBeenCalledWith({ kind: 'unit', cadastralId: 'C' });
	});

	it('nothing within 50 m', async () => {
		const t = setup({ units: [] });
		await t.button().click();
		t.geo.fix(10);
		await expect.element(t.box()).toHaveTextContent('50 m raadiuses ei ole ühtki katastriüksust.');
	});

	it('an opening error stays in the box', async () => {
		const t = setup({
			units: [unit('A', { inside: true, distance_m: 0 })],
			openOnMap: async () => 'Katastriüksusel pole kinnistut.'
		});
		await t.button().click();
		t.geo.fix(10);
		await t.screen.getByRole('button', { name: 'Ava kogu kinnistu' }).click();
		await expect.element(t.box()).toHaveTextContent('Katastriüksusel pole kinnistut.');
		expect(t.gps.wants('map')).toBe(false);
		await expect.element(t.screen.getByRole('button', { name: 'Ava kogu kinnistu' })).toBeEnabled();
	});

	it("shows the backend's detail", async () => {
		const t = setup({ units: new ApiError('Asukoht ei ole Eestis.', 422) });
		await t.button().click();
		t.geo.fix(10);
		await expect.element(t.box()).toHaveTextContent('Asukoht ei ole Eestis.');
	});

	it('a denied location', async () => {
		const t = setup();
		await t.button().click();
		t.geo.error(1);
		await expect
			.element(t.box())
			.toHaveTextContent('Asukoha luba puudub. Luba see brauseri seadetes.');
		expect(t.gps.wants('lookup')).toBe(false);
	});

	it('an unavailable location: shown while waiting, the error after 15 s', async () => {
		const t = setup();
		await t.button().click();
		t.geo.error(2);
		await expect.element(t.box()).toHaveTextContent('Asukohta ei õnnestu leida.');
		await expect.element(t.box()).toHaveTextContent('Otsin asukohta…');
		t.timeUp();
		await expect.element(t.box()).not.toHaveTextContent('Otsin asukohta…');
		await expect.element(t.box()).toHaveTextContent('Asukohta ei õnnestu leida.');
		expect(t.gps.wants('lookup')).toBe(false);
	});

	it('Escape cancels and stops the lookup', async () => {
		const t = setup();
		await t.button().click();
		await expect.element(t.box()).toBeVisible();
		await userEvent.keyboard('{Escape}');
		await expect.element(t.screen.getByRole('dialog')).not.toBeInTheDocument();
		expect(t.gps.wants('lookup')).toBe(false);
		expect(t.geo.geolocation.clearWatch).toHaveBeenCalled();
		await expect.element(t.button()).toHaveFocus();
	});

	it('"Loobu" cancels; a fix afterwards searches nothing', async () => {
		const t = setup();
		await t.button().click();
		await t.screen.getByRole('button', { name: 'Loobu' }).click();
		await expect.element(t.screen.getByRole('dialog')).not.toBeInTheDocument();
		t.geo.fix(10);
		t.timeUp();
		expect(t.fetchUnitsNear).not.toHaveBeenCalled();
	});

	it('the privacy line once per browser', async () => {
		const t = setup({ seenPrivacy: false });
		const line = /Asukoht saadetakse kinnistute leidmiseks Maa- ja Ruumiametile/;
		await t.button().click();
		await expect.element(t.box()).toHaveTextContent(line);
		await t.screen.getByRole('button', { name: 'Loobu' }).click();
		await t.button().click();
		await expect.element(t.box()).toBeVisible();
		await expect.element(t.box()).not.toHaveTextContent(line);
	});
});
