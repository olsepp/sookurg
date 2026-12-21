import { tick } from 'svelte';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { DisplayMessage } from '#lib/chat/store.svelte.js';
import type { FeatureCollection } from '#lib/chat/types.js';
import { MapState } from '#lib/map/state.svelte.js';
import Message from './Message.svelte';

const A = '10501:001:0003';
const B = '21401:001:0123';

function stands(...names: string[]): FeatureCollection {
	return {
		type: 'FeatureCollection',
		features: names.map((stand) => ({
			type: 'Feature',
			geometry: { type: 'Polygon', coordinates: [] },
			properties: { stand }
		}))
	};
}

/** The map's protection requests: nothing near (no request leaves the test). */
const nothingNear = {
	unit: async () => ({ type: 'FeatureCollection' as const, features: [] })
};

function mapWithStands(cadastralId = A, ...names: string[]): MapState {
	const map = new MapState(async () => stands(), undefined, nothingNear);
	const geojson = stands(...(names.length ? names : ['1', '2', '3', '4']));
	map.apply({
		type: 'map',
		layer: 'stands',
		scope: `ky:${cadastralId}`,
		cadastral_id: cadastralId,
		geojson,
		highlight: null,
		outline: null
	});
	return map;
}

function answer(content: string, extra: Partial<DisplayMessage> = {}): DisplayMessage {
	const message = $state<DisplayMessage>({ id: 1, role: 'assistant', content, ...extra });
	return message;
}

/** A Markdown table: the header row, then the body rows. */
function table(header: string[], rows: string[][]): string {
	const line = (cells: string[]) => `| ${cells.join(' | ')} |`;
	return [line(header), line(header.map(() => '---')), ...rows.map(line)].join('\n');
}

const STAND_TABLE = table(
	['Eraldis', 'pindala (ha)', 'vanus'],
	[
		['4', '3,2', '45'],
		['3', '4', '30'], // a "4" in the area column
		['99', '1', '4'] // not a stand of this parcel
	]
);
const OTHER_TABLE = table(['Puuliik', 'Eraldis'], [['4', '4']]);

function links(container: HTMLElement): string[] {
	return Array.from(container.querySelectorAll<HTMLElement>('button.stand-link')).map(
		(button) => button.dataset.stand ?? ''
	);
}

function visibleRows(container: HTMLElement): number {
	return Array.from(container.querySelectorAll('tbody tr')).filter(
		(row) => !(row as HTMLElement).hidden
	).length;
}

function toggle(container: HTMLElement): HTMLButtonElement | null {
	return container.querySelector('button.table-toggle');
}

describe('stand links', () => {
	it('links only first-column cells of stand tables that name a stand of this parcel', async () => {
		const map = mapWithStands();
		const message = answer(`${STAND_TABLE}\n\n${OTHER_TABLE}`, { standsScope: `ky:${A}` });
		const { container } = await render(Message, { props: { message, map } });
		await tick();

		expect(links(container)).toEqual(['4', '3']);
		const areaCell = container.querySelectorAll('tbody tr')[1].children[1];
		expect(areaCell.textContent).toBe('4');
		expect(areaCell.querySelector('button')).toBeNull();
	});

	it('shows a clicked stand on the map', async () => {
		const map = mapWithStands(A, '1', '4', '4');
		const message = answer(STAND_TABLE, { standsScope: `ky:${A}` });
		const { container } = await render(Message, { props: { message, map } });
		await tick();

		container.querySelector<HTMLButtonElement>('button[data-stand="4"]')!.click();
		expect(map.highlight?.name).toBe('4');
		expect(map.highlight?.geojson.features).toHaveLength(2); // both stands named "4"
		expect(map.fitTarget).toBe('stand');
		expect(map.open).toBe(true);
	});

	it('turns the links back into text when the map moves to another parcel', async () => {
		const map = mapWithStands();
		const message = answer(STAND_TABLE, { standsScope: `ky:${A}` });
		const { container } = await render(Message, { props: { message, map } });
		await tick();
		expect(links(container)).toEqual(['4', '3']);

		map.apply({
			type: 'map',
			layer: 'parcel',
			scope: `ky:${B}`,
			cadastral_id: B,
			geojson: stands(),
			highlight: null,
			outline: null
		});
		await tick();
		expect(links(container)).toEqual([]);
		expect(container.querySelector('tbody td')?.textContent).toBe('4');
	});

	it('has no links for an answer about another parcel', async () => {
		const map = mapWithStands(B);
		const message = answer(STAND_TABLE, { standsScope: `ky:${A}` });
		const { container } = await render(Message, { props: { message, map } });
		await tick();
		expect(links(container)).toEqual([]);
	});
});

describe("stand links in a property's table", () => {
	const PROPERTY = 'kinnistu:149838';
	const U1 = '28401:001:0640';
	const U2 = '35402:003:0542';

	/** The property's stands on the map: stand "1" in both units, "2" only in U2. */
	function propertyMap(): MapState {
		const map = new MapState(async () => stands(), undefined, nothingNear);
		const feature = (cadastral_id: string, stand: string) => ({
			type: 'Feature' as const,
			geometry: { type: 'Polygon', coordinates: [] },
			properties: { cadastral_id, stand }
		});
		const base = { type: 'map' as const, scope: PROPERTY, cadastral_id: null, highlight: null };
		map.apply({
			...base,
			layer: 'stands',
			geojson: {
				type: 'FeatureCollection',
				features: [feature(U1, '1'), feature(U2, '1'), feature(U2, '2')]
			},
			outline: null
		});
		return map;
	}

	const PROPERTY_TABLE = table(
		['Katastriüksus', 'Eraldis', 'pindala (ha)'],
		[
			[U1, '1', '2,1'],
			[U2, '1', '0,4'],
			[U2, '2', '1'] // a "1" in the area column
		]
	);

	function unitsOfLinks(container: HTMLElement): (string | undefined)[] {
		return Array.from(container.querySelectorAll<HTMLElement>('button.stand-link')).map(
			(button) => button.dataset.cadastralId
		);
	}

	it("links each row's stand to its own unit", async () => {
		const map = propertyMap();
		const message = answer(PROPERTY_TABLE, { standsScope: PROPERTY });
		const { container } = await render(Message, { props: { message, map } });
		await tick();

		expect(links(container)).toEqual(['1', '1', '2']);
		expect(unitsOfLinks(container)).toEqual([U1, U2, U2]);
		const unitCell = container.querySelector('tbody td');
		expect(unitCell?.querySelector('button')).toBeNull(); // the cadastral number stays text

		container.querySelectorAll<HTMLButtonElement>('button.stand-link')[1].click();
		const highlighted = map.highlight?.geojson.features ?? [];
		expect(highlighted.map((f) => f.properties?.cadastral_id)).toEqual([U2]);
		expect(map.open).toBe(true);
	});

	it('has no links while the map shows something else', async () => {
		const map = mapWithStands(A, '1', '2');
		const message = answer(PROPERTY_TABLE, { standsScope: PROPERTY });
		const { container } = await render(Message, { props: { message, map } });
		await tick();
		expect(links(container)).toEqual([]);
	});
});

describe('long tables', () => {
	const rows = Array.from({ length: 60 }, (_, i) => [`SJ1-${i + 1}`, '1,0']);
	const LONG_TABLE = table(['Eraldis', 'pindala (ha)'], rows);

	it('scroll sideways in their own box', async () => {
		const { container } = await render(Message, { props: { message: answer(OTHER_TABLE) } });
		await tick();
		const table = container.querySelector('table')!;
		expect(table.parentElement?.classList.contains('overflow-x-auto')).toBe(true);
	});

	it('collapse to 10 rows, expand, and stay expanded across a re-render', async () => {
		const message = answer(LONG_TABLE);
		const { container } = await render(Message, { props: { message } });
		await tick();

		expect(visibleRows(container)).toBe(10);
		expect(toggle(container)?.textContent).toBe('Näita kõiki (60)');

		toggle(container)!.click();
		await tick();
		expect(visibleRows(container)).toBe(60);
		expect(toggle(container)?.textContent).toBe('Näita vähem');

		message.content += '\n\nLisainfo.'; // the HTML is rendered again
		await tick();
		expect(container.textContent).toContain('Lisainfo.');
		expect(visibleRows(container)).toBe(60);
		expect(toggle(container)?.textContent).toBe('Näita vähem');

		toggle(container)!.click();
		await tick();
		expect(visibleRows(container)).toBe(10);
	});

	it('are not collapsed while the answer streams', async () => {
		const message = answer(LONG_TABLE);
		const screen = await render(Message, { props: { message, streaming: true } });
		await tick();
		expect(visibleRows(screen.container)).toBe(60);
		expect(toggle(screen.container)).toBeNull();

		await screen.rerender({ message, streaming: false });
		await tick();
		expect(visibleRows(screen.container)).toBe(10);
	});

	it('leave short tables alone', async () => {
		const { container } = await render(Message, { props: { message: answer(STAND_TABLE) } });
		await tick();
		expect(visibleRows(container)).toBe(3);
		expect(toggle(container)).toBeNull();
	});
});

describe('retry', () => {
	it('shows "Proovi uuesti" under a failed answer when it can be retried', async () => {
		const onretry = vi.fn();
		const message = answer('', { error: 'Keelemudeli teenus andis vea. Proovi uuesti.' });
		const screen = await render(Message, { props: { message, onretry } });

		await screen.getByRole('button', { name: 'Proovi uuesti' }).click();
		expect(onretry).toHaveBeenCalledOnce();
	});

	it('has no retry button without a handler', async () => {
		const message = answer('', { error: 'Viga.' });
		const { container } = await render(Message, { props: { message } });
		expect(container.textContent).not.toContain('Proovi uuesti');
	});
});

describe('map note', () => {
	const NOTE = 'Kaardil: kinnistu 5765750 (Surju metskond 4 · 3 katastriüksust)';
	const sources = [
		{ source: 'Maa- ja Ruumiamet, katastriregister', details: ['muudetud 03.11.2026'] }
	];

	it('is a grey line with its sources, no bubble and no retry', async () => {
		const message: DisplayMessage = { id: 1, role: 'map', content: NOTE, sources };
		const screen = await render(Message, { props: { message, onretry: () => {} } });
		await expect.element(screen.getByRole('button', { name: NOTE })).toBeVisible();
		expect(screen.container.textContent).toContain(
			'Allikad: Maa- ja Ruumiamet, katastriregister (muudetud 03.11.2026)'
		);
		expect(screen.container.querySelector('.prose')).toBeNull();
		expect(screen.container.textContent).not.toContain('Proovi uuesti');
	});

	it('opens the map on a click', async () => {
		const map = new MapState(async () => stands(), undefined, nothingNear);
		const message: DisplayMessage = { id: 1, role: 'map', content: NOTE };
		const screen = await render(Message, { props: { message, map } });
		expect(map.open).toBe(false);
		await screen.getByRole('button', { name: NOTE }).click();
		expect(map.open).toBe(true);
	});
});

describe('while locked (spec 15 §7.4)', () => {
	const LOCKED = 'Rada salvestub. Lõpeta rada enne.';

	it('disables "Proovi uuesti" and a map note', async () => {
		const failed = answer('', { error: 'Viga.' });
		const retry = await render(Message, {
			props: { message: failed, onretry: () => {}, locked: true }
		});
		const button = retry.getByRole('button', { name: 'Proovi uuesti' });
		await expect.element(button).toBeDisabled();
		await expect.element(button).toHaveAttribute('title', LOCKED);
		retry.unmount();

		const note: DisplayMessage = { id: 1, role: 'map', content: 'Kaardil: kinnistu 1' };
		const screen = await render(Message, { props: { message: note, locked: true } });
		await expect
			.element(screen.getByRole('button', { name: 'Kaardil: kinnistu 1' }))
			.toBeDisabled();
	});
});
