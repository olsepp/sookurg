import { describe, expect, it } from 'vitest';
import { startBlocked, tapBlocked, type StartState, type TapState } from './gps-buttons';
import { MAX_LINE_POINTS, type LonLat } from './measure';
import type { BorderQuestion } from './state.svelte';

const P: LonLat = [26, 58];
const question = (at: 'start' | 'end') => ({ at }) as BorderQuestion;
const points = (n: number) => Array.from({ length: n }, () => P);

describe('tapBlocked', () => {
	const free: TapState = {
		tool: 'path',
		borderQuestion: null,
		areaChoice: null,
		recording: false,
		canPinTrackPoint: true,
		areaPoints: [],
		canStartArea: true,
		linePoints: [],
		canStartMeasurement: true
	};

	it.each<[string, Partial<TapState>, string | null]>([
		['nothing in the way', {}, null],
		['a start question', { borderQuestion: question('start') }, null],
		['an end question', { borderQuestion: question('end') }, 'Vasta enne piiri küsimusele.'],
		[
			'the side choice',
			{ tool: 'area', areaChoice: {} as TapState['areaChoice'] },
			'Vali enne, kumb pool jääb alaks.'
		],
		['a track over 100 points', { recording: true, linePoints: points(300) }, null],
		[
			'no room for a pinned point',
			{ recording: true, canPinTrackPoint: false },
			'Rohkem käsitsi punkte joonele ei mahu. Lõpeta joon.'
		],
		['no room for an area', { tool: 'area', canStartArea: false }, 'Rohkem alasid ei mahu.'],
		[
			'the last area, being drawn',
			{ tool: 'area', canStartArea: false, areaPoints: points(1) },
			null
		],
		['no room for a line', { canStartMeasurement: false }, 'Rohkem mõõtmisi ei mahu.'],
		['the last line, being drawn', { canStartMeasurement: false, linePoints: points(1) }, null],
		[
			'a full line',
			{ linePoints: points(MAX_LINE_POINTS) },
			'Kõige rohkem 100 punkti. Lõpeta joon.'
		]
	])('%s', (_, state, reason) => {
		expect(tapBlocked({ ...free, ...state }, true)).toBe(reason);
	});

	it('waits for a good fix before anything else', () => {
		const state = { ...free, borderQuestion: question('end') };
		expect(tapBlocked(state, false)).toBe('Ootan täpset asukohta.');
	});
});

describe('startBlocked', () => {
	const free: StartState = { borderQuestion: null, canStartTrack: true, linePoints: [] };
	const ready = { status: 'on', good: true, busy: false } as const;

	it('gives the first reason that applies', () => {
		expect(startBlocked(free, ready)).toBeNull();
		const worst = { ...free, borderQuestion: question('end'), canStartTrack: false };
		const none = { good: false, busy: true };
		expect(startBlocked(worst, { ...none, status: 'denied' })).toBe('Asukoha luba puudub.');
		expect(startBlocked(worst, { ...none, status: 'unavailable' })).toBe('Asukohta ei leia.');
		expect(startBlocked(worst, { ...none, status: 'starting' })).toBe('Ootan täpset asukohta.');
		expect(startBlocked(worst, { ...ready, busy: true })).toBe('Ootan vastust.');
		expect(startBlocked(worst, ready)).toBe('Vasta enne piiri küsimusele.');
	});

	it('tells a full line from a full list', () => {
		const full = { ...free, canStartTrack: false };
		expect(startBlocked(full, ready)).toBe('Rohkem mõõtmisi ei mahu.');
		expect(startBlocked({ ...full, linePoints: points(MAX_LINE_POINTS) }, ready)).toBe(
			'Kõige rohkem 100 punkti. Lõpeta joon.'
		);
	});
});
