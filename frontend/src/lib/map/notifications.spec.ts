import { describe, expect, it } from 'vitest';
import {
	groupOf,
	hatchBackground,
	hatchTile,
	NOTIFICATION_ATTRIBUTION,
	NOTIFICATION_GROUPS,
	NOTIFICATION_STYLES,
	notificationLegend,
	type NotificationFeature,
	type NotificationGroup
} from './notifications';
import { legendBorder } from './protection';

function feature(
	group: NotificationGroup | string,
	area_ha: number | null,
	work_type = 'lageraie'
): NotificationFeature {
	return {
		type: 'Feature',
		geometry: { type: 'Polygon', coordinates: [] },
		properties: {
			number: '50001248681',
			cadastral_id: '86301:004:0446',
			stand: '7',
			work_type,
			work_code: 'LR',
			group: group as NotificationGroup,
			area_ha,
			volume_m3: null,
			decided: '2026-10-13',
			valid_until: '2028-10-12'
		}
	};
}

describe('notificationLegend', () => {
	it('has one row per group present, in legend order, with counts and areas', () => {
		// Property 855106: LR ×2, SR ×2, AR, HR, given out of order.
		const rows = notificationLegend([
			feature('tending', 2.77, 'harvendusraie'),
			feature('clear_cut', 0.58),
			feature('tending', 1.23, 'sanitaarraie'),
			feature('regeneration', 0.29, 'aegjärkne raie'),
			feature('clear_cut', 0.84),
			feature('tending', 0.82, 'sanitaarraie')
		]);
		expect(rows.map((row) => [row.label, row.count, row.area])).toEqual([
			['Lageraie', 2, '1,42 ha'],
			['Muu uuendusraie', 1, '0,29 ha'],
			['Hooldusraie', 3, '4,82 ha']
		]);
		expect(rows[0].style).toBe(NOTIFICATION_STYLES.clear_cut);
	});

	it('counts an unknown group as "Muu", and a row without an area', () => {
		const rows = notificationLegend([feature('something_new', 1.5), feature('other', null)]);
		expect(rows.map((row) => [row.group, row.count, row.areaHa])).toEqual([['other', 2, 1.5]]);
	});

	it('is empty without features', () => {
		expect(notificationLegend([])).toEqual([]);
	});
});

describe('groupOf', () => {
	it('keeps a known group and makes anything else "other"', () => {
		for (const group of NOTIFICATION_GROUPS) expect(groupOf(group)).toBe(group);
		expect(groupOf('XX')).toBe('other');
		expect(groupOf(undefined)).toBe('other');
	});
});

describe('NOTIFICATION_STYLES', () => {
	it("follows spec 13 §8.3's starting styles: dark hatching, no other fill", () => {
		const { clear_cut, regeneration, tending, other } = NOTIFICATION_STYLES;
		for (const style of [clear_cut, regeneration, tending, other]) {
			expect(style.color).toBe('#1c1917');
		}
		expect([clear_cut.width, clear_cut.hatch]).toEqual([
			2,
			{ direction: 'up', spacing: 5, width: 1.5 }
		]);
		expect([regeneration.width, regeneration.hatch.spacing]).toEqual([2, 10]);
		expect(tending.hatch.direction).toBe('down');
		expect(other.hatch.direction).toBe('cross');
		expect(legendBorder(clear_cut)).toBe('solid');
		expect(legendBorder(tending)).toBe('dashed');
		expect(legendBorder(other)).toBe('dashed');
	});
});

describe('hatchTile', () => {
	it('repeats lines `spacing` apart across them, scaled to the device pixels', () => {
		const tile = hatchTile({ direction: 'up', spacing: 5, width: 1.5 }, 2);
		expect(tile.size).toBe(14); // 5 · √2 · 2, rounded
		expect(tile.lineWidth).toBe(3);
		// Rising: bottom-left to top-right, and the neighbours' bits in the other two corners.
		expect(tile.segments).toEqual([
			[0, 14, 14, 0],
			[-3, 3, 3, -3],
			[11, 17, 17, 11]
		]);
	});

	it('falls the other way, or both for a cross-hatch', () => {
		const down = hatchTile({ direction: 'down', spacing: 10, width: 1 });
		expect(down.size).toBe(14);
		expect(down.segments[0]).toEqual([0, 0, 14, 14]);
		const cross = hatchTile({ direction: 'cross', spacing: 10, width: 1 });
		expect(cross.segments).toHaveLength(6);
	});
});

describe('hatchBackground', () => {
	it('draws the legend swatch with the same lines', () => {
		expect(hatchBackground(NOTIFICATION_STYLES.clear_cut)).toBe(
			'repeating-linear-gradient(135deg, #1c1917 0 1.5px, transparent 1.5px 5px)'
		);
		expect(hatchBackground(NOTIFICATION_STYLES.tending)).toBe(
			'repeating-linear-gradient(45deg, #1c1917 0 1px, transparent 1px 10px)'
		);
		expect(hatchBackground(NOTIFICATION_STYLES.other).split('repeating')).toHaveLength(3);
	});
});

describe('NOTIFICATION_ATTRIBUTION', () => {
	it('names the source', () => {
		expect(NOTIFICATION_ATTRIBUTION).toBe('Metsateatised: Keskkonnaagentuur (metsaregister)');
	});
});
