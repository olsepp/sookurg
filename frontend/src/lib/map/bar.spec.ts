import { describe, expect, it } from 'vitest';
import { barView, openQuestion, pillView, type BarGps, type BarInput, type BarMap } from './bar';
import { MAX_LINE_POINTS, type LonLat } from './measure';
import type { AreaChoice, BorderQuestion } from './state.svelte';

const NOW = 100_000;
const P: LonLat = [26, 58];
const points = (n: number) => Array.from({ length: n }, () => P);
const items = (n: number) => Array.from({ length: n }, () => ({})) as never[];
const question = (at: 'start' | 'end') => ({ at }) as BorderQuestion;

const base: BarMap = {
	tool: 'path',
	gpsMode: false,
	gpsTrack: false,
	recording: false,
	paused: false,
	trackFull: false,
	toolSwitch: null,
	borderQuestion: null,
	areaChoice: null,
	linePoints: [],
	areaPoints: [],
	measurements: [],
	areas: [],
	measureUnit: 'm',
	dragBlocked: false,
	canFinishLine: true,
	canStartTrack: true,
	canStartMeasurement: true,
	canStartArea: true,
	canCloseArea: false,
	canEndAlongOutline: false,
	canAddNote: true,
	measurementsSaveError: null
};

const gpsWith = (over: Partial<BarGps> = {}, accuracy = 6, age = 0): BarGps => ({
	status: 'on',
	fix: { point: P, accuracy, time: NOW - age },
	screenLock: 'wakelock',
	supported: true,
	secure: true,
	...over
});

const GPS = { gpsMode: true };
const READY = { gpsMode: true, gpsTrack: true };
const TRACK = { ...READY, recording: true, linePoints: points(9) };

function view(map: Partial<BarMap>, over: Partial<BarInput> = {}) {
	return barView({ map: { ...base, ...map }, gps: gpsWith(), now: NOW, meters: 214, ...over });
}
const texts = (v: ReturnType<typeof barView>) => v.lines.map(({ text }) => text);

describe('barView: the table (spec 16 §5.2)', () => {
	it.each<[string, Partial<BarMap>, string, string[], string[]]>([
		['tool switch', { ...TRACK, toolSwitch: 'area' }, '214 m', ['Rada on pooleli'], []],
		['end of a track', { ...TRACK, borderQuestion: question('end') }, '214 m', ['Rada lõpeb'], []],
		[
			'end of a line',
			{ ...GPS, linePoints: points(3), borderQuestion: question('end') },
			'214 m',
			['Lõpp-punkt'],
			[]
		],
		[
			'end of an area',
			{ ...GPS, tool: 'area', areaPoints: points(4), borderQuestion: question('end') },
			'Ala · 4 punkti',
			['Lõpp-punkt'],
			[]
		],
		[
			'the side',
			{
				tool: 'area',
				areaPoints: points(3),
				areaChoice: { points: points(4) } as unknown as AreaChoice
			},
			'Ala · 4 punkti',
			['Vali pool'],
			[]
		],
		['recording', TRACK, '214 m', ['Salvestan · ±6 m'], ['tap', 'pause', 'finish']],
		['paused', { ...TRACK, paused: true }, '214 m', ['Peatatud'], ['tap', 'resume', 'finish']],
		['track mode', READY, 'Rada', ['Pole alustatud · ±6 m'], ['start']],
		[
			'points, GPS',
			{ ...GPS, linePoints: points(2) },
			'Kokku 214 m',
			['±6 m'],
			['tap', 'undo', 'finish']
		],
		[
			'straight line, GPS',
			{ ...GPS, tool: 'measure', linePoints: points(1) },
			'Sirgjoon',
			['±6 m'],
			['tap', 'undo']
		],
		[
			'area, GPS',
			{ ...GPS, tool: 'area', areaPoints: points(1) },
			'Ala · 1 punkt',
			['±6 m'],
			['tap', 'undo']
		],
		['GPS, nothing drawn', GPS, 'Puuduta alguspunkti.', ['±6 m'], ['tap']],
		[
			'points',
			{ linePoints: points(2) },
			'Kokku 214 m',
			['Puuduta järgmist punkti.'],
			['finish', 'undo']
		],
		[
			'straight line',
			{ tool: 'measure', linePoints: points(1) },
			'Sirgjoon',
			['Puuduta lõpp-punkti.'],
			['undo']
		],
		[
			'area',
			{ tool: 'area', areaPoints: points(2) },
			'Ala · 2 punkti',
			['Puuduta järgmist nurka.'],
			['undo']
		],
		['line, nothing drawn', {}, 'Puuduta alguspunkti.', [], []],
		['area, nothing drawn', { tool: 'area' }, 'Puuduta esimest nurka.', [], []],
		['note', { tool: 'note', gpsMode: true }, 'Puuduta märke kohta.', [], []],
		[
			'finished',
			{ tool: 'select', measurements: items(1), areas: items(1) },
			'1 mõõtmine · 1 ala',
			[],
			[]
		],
		['finished lines', { tool: 'select', measurements: items(2) }, '2 mõõtmist', [], []],
		[
			'a save error only',
			{ tool: 'select', measurementsSaveError: 'Ei salvestunud.' },
			'Mõõtmine',
			['Ei salvestunud.'],
			[]
		]
	])('%s', (_, map, main, lines, buttons) => {
		const v = view(map);
		expect([v.main, texts(v), v.buttons]).toEqual([main, lines, buttons]);
	});

	it('has three looks: not started, recording, paused; and an ending track', () => {
		const look = (map: Partial<BarMap>) => {
			const { mark, tone } = view(map);
			return [mark, tone];
		};
		expect(look(READY)).toEqual([null, 'plain']);
		expect(look(TRACK)).toEqual(['recording', 'recording']);
		expect(look({ ...TRACK, paused: true })).toEqual(['paused', 'paused']);
		expect(look({ ...TRACK, borderQuestion: question('end') })).toEqual(['ended', 'plain']);
		expect(look({ ...TRACK, toolSwitch: 'area' })).toEqual(['recording', 'recording']);
	});

	it('GPS mode without a usable GPS counts as none', () => {
		for (const gps of [undefined, gpsWith({ secure: false }), gpsWith({ supported: false })]) {
			expect(view(GPS, { gps }).buttons).toEqual([]);
		}
	});

	it.each<[string, Partial<BarMap>, string]>([
		[
			'ends on its border',
			{ areaPoints: points(3), canEndAlongOutline: true },
			'Lõpeta samal piiril.'
		],
		['closes', { areaPoints: points(3), canCloseArea: true }, 'Lõpeta esimesel nurgal.'],
		['full areas', { canStartArea: false }, 'Rohkem ei mahu.'],
		['full lines', { tool: 'path', canStartMeasurement: false }, 'Rohkem ei mahu.'],
		['full notes', { tool: 'note', canAddNote: false }, 'Rohkem ei mahu.'],
		['full line', { tool: 'path', linePoints: points(MAX_LINE_POINTS) }, 'Joon on täis. Lõpeta.']
	])('hint: %s', (_, map, hint) => {
		const v = view({ tool: 'area', ...map });
		expect([v.main, ...texts(v)]).toContain(hint);
	});

	it.each<[string, Partial<BarGps>, Partial<BarInput>, string]>([
		['no permission', { status: 'denied', fix: null }, {}, 'Asukoha luba puudub.'],
		['no position', { status: 'unavailable', fix: null }, {}, 'Asukohta ei leia.'],
		['no fix yet', { status: 'starting', fix: null }, {}, 'Otsin asukohta…'],
		['a poor fix', { fix: { point: P, accuracy: 45, time: NOW } }, {}, 'Ootan täpset asukohta.'],
		['an answer streams', {}, { busy: true }, 'Ootan vastust.'],
		[
			'ready, but the screen may go off',
			{ screenLock: 'none' },
			{},
			'Pole alustatud. Hoia ekraan sees, muidu GPS peatub.'
		]
	])('before "● Alusta": %s', (_, gps, over, line) => {
		expect(texts(view(READY, { gps: gpsWith(gps), ...over }))).toEqual([line]);
	});
});

describe('barView: the warnings', () => {
	it('come in their order, each until its cause is gone', () => {
		const map: { -readonly [K in keyof BarMap]?: BarMap[K] } = {
			tool: 'area',
			gpsMode: true,
			recording: true,
			trackFull: true,
			dragBlocked: true,
			measurementsSaveError: 'Ei salvestunud.'
		};
		const over: Partial<BarInput> = {
			locked: true,
			refusal: 'border',
			questionHidden: true,
			gps: gpsWith({}, 45)
		};
		const seen: (string | undefined)[] = [];
		const next = () => {
			const v = view(map, over);
			seen.push(`${v.warning}: ${texts(v).at(-1)}`);
		};
		next();
		over.locked = false;
		next();
		map.dragBlocked = false;
		next();
		over.refusal = null;
		next();
		map.trackFull = false;
		next();
		over.gps = gpsWith();
		next();
		over.questionHidden = false;
		next();
		expect(seen).toEqual([
			'locked: Lõpeta rada enne.',
			'refused: Küljed ei tohi ristuda.',
			'refused: Joon ei tohi piiri ületada.',
			'full: Rada on täis. Lõpeta.',
			'poor: Täpsus ±45 m on halb.',
			'question: Algpunkt piirile? ⌃',
			'save: Ei salvestunud.'
		]);
	});

	it.each<[string, BarGps, string]>([
		['denied', gpsWith({ status: 'denied', fix: null }), 'Asukoha luba puudub.'],
		['unavailable', gpsWith({ status: 'unavailable' }), 'Asukohta ei leia.'],
		['old', gpsWith({}, 6, 11_000), 'Asukoht puudub. Oota…'],
		['poor', gpsWith({}, 45), 'Täpsus ±45 m on halb.']
	])('GPS: %s', (kind, gps, text) => {
		const v = view({ ...GPS, linePoints: points(2) }, { gps });
		expect([v.warning, texts(v)]).toEqual([kind, [text]]);
		// Without GPS mode it is nobody's business.
		expect(view({ linePoints: points(2) }, { gps }).warning).toBeNull();
	});

	it('leave the word of an open track where it is', () => {
		expect(texts(view(TRACK, { locked: true }))).toEqual(['Salvestan', 'Lõpeta rada enne.']);
		const paused = { ...TRACK, paused: true };
		expect(texts(view(paused, { questionHidden: true }))).toEqual([
			'Peatatud',
			'Algpunkt piirile? ⌃'
		]);
	});

	it('a track with one point says why "Lõpeta" waits', () => {
		expect(texts(view({ ...TRACK, canFinishLine: false }))).toEqual([
			'Salvestan',
			'Kõnni veel veidi.'
		]);
	});

	it('a finished track is said for a while, in any tool', () => {
		const saved = { text: 'Salvestatud: 386 m', tone: 'saved' };
		expect(view(READY, { saved: 386, gps: gpsWith({}, 45) }).lines).toEqual([saved]);
		expect(view({ tool: 'select' }, { saved: 386 }).lines).toEqual([saved]);
		expect(texts(view(TRACK, { saved: 386 }))).toEqual(['Salvestan · ±6 m']);
	});
});

describe('openQuestion', () => {
	it('names the one to answer first', () => {
		expect(openQuestion(base)).toBeNull();
		expect(openQuestion({ ...base, borderQuestion: question('start') })).toBe('start');
		expect(openQuestion({ ...base, borderQuestion: question('end') })).toBe('end');
		expect(openQuestion({ ...base, areaChoice: {} as AreaChoice })).toBe('side');
		const start = { ...TRACK, borderQuestion: question('start') };
		expect(openQuestion({ ...base, ...start, toolSwitch: 'area' })).toBe('switch');
	});
});

describe('pillView (spec 16 §5.4)', () => {
	it.each<[string, Partial<BarMap>, string, string | null, string]>([
		['recording', TRACK, '214 m', 'recording', 'Rada salvestub, 214 m'],
		['paused', { ...TRACK, paused: true }, '214 m', 'paused', 'Rada on peatatud, 214 m'],
		['a line', { linePoints: points(2) }, 'Kokku 214 m', null, 'Kokku 214 m'],
		['a straight line', { tool: 'measure', linePoints: points(1) }, 'Sirgjoon', null, 'Sirgjoon'],
		['an area', { tool: 'area', areaPoints: points(4) }, 'Ala · 4 punkti', null, 'Ala · 4 punkti'],
		['nothing drawn', {}, 'Mõõtmine', null, 'Mõõtmine']
	])('%s', (_, map, main, mark, label) => {
		expect(pillView({ ...base, ...map }, 214)).toMatchObject({ main, mark, label });
	});
});
