/**
 * What the phone's bar and pill show (spec 16 §5.2, §5.4): the table of states, the short
 * hints and the warnings, as pure functions of the state. `MeasureBar` only draws them.
 */
import type { GpsStatus } from './gps.svelte';
import { startBlocked } from './gps-buttons';
import { formatDistance, MAX_LINE_POINTS } from './measure';
import { MSG_FINISH_TRACK, type MapState } from './state.svelte';
import { MAX_FIX_AGE, usable, type Fix } from './track';

/** The bar's three states (§5.3, §5.4). */
export type SheetState = 'bar' | 'sheet' | 'pill';

/** The question that is open: only a start question may be hidden unanswered (§5.5). */
export type OpenQuestion = 'switch' | 'end' | 'side' | 'start';

/** `undo`, `pause` and `resume` are icon buttons. */
export type BarButton = 'tap' | 'start' | 'pause' | 'resume' | 'undo' | 'finish';

/** The sign before the main line: a pulsing red dot, ⏸, or the grey dot of a track that ends. */
export type BarMark = 'recording' | 'paused' | 'ended';

/** What a warning is about. A new one brings the bar back from the pill. */
export type WarningKind =
	'locked' | 'refused' | 'full' | 'denied' | 'unavailable' | 'old' | 'poor' | 'question' | 'save';

export interface BarLine {
	text: string;
	tone: 'plain' | 'amber' | 'red' | 'saved';
}

export interface BarView {
	main: string;
	mark: BarMark | null;
	/**
	 * Under the main line: none, one or two. While a track is open, a warning comes under
	 * "Salvestan" / "Peatatud", not in its place: the word is always there (§5.9).
	 */
	lines: BarLine[];
	buttons: BarButton[];
	/** The bar's and pill's colours: a recording and a paused track each have their own. */
	tone: 'plain' | 'recording' | 'paused';
	warning: WarningKind | null;
}

/** What the bar reads of the map; a `MapState` is one. */
export type BarMap = Pick<
	MapState,
	| 'tool'
	| 'gpsMode'
	| 'gpsTrack'
	| 'recording'
	| 'paused'
	| 'trackFull'
	| 'toolSwitch'
	| 'borderQuestion'
	| 'areaChoice'
	| 'linePoints'
	| 'areaPoints'
	| 'measurements'
	| 'areas'
	| 'measureUnit'
	| 'dragBlocked'
	| 'canFinishLine'
	| 'canStartTrack'
	| 'canStartMeasurement'
	| 'canStartArea'
	| 'canCloseArea'
	| 'canEndAlongOutline'
	| 'canAddNote'
	| 'measurementsSaveError'
>;

/** What the bar reads of the position; a `GpsTracker` is one. */
export interface BarGps {
	status: GpsStatus;
	fix: Fix | null;
	screenLock: string;
	supported: boolean;
	secure: boolean;
}

export interface BarInput {
	map: BarMap;
	gps?: BarGps;
	/** For a fix's age (ms). */
	now: number;
	/** The length of the line being drawn, its placed points only (metres). */
	meters: number;
	/** An answer streams (or a chat loads): "Alusta" waits. */
	busy?: boolean;
	/** The area refused a point. */
	refusal?: 'sides' | 'border' | null;
	/** A locked control was just tapped (§5.9). */
	locked?: boolean;
	/** The length of the track just finished, while "Salvestatud" shows. */
	saved?: number | null;
	/** The start question is open, but the sheet with it is closed. */
	questionHidden?: boolean;
}

const plain = (text: string): BarLine => ({ text, tone: 'plain' });

export function openQuestion(
	map: Pick<BarMap, 'toolSwitch' | 'recording' | 'borderQuestion' | 'areaChoice'>
): OpenQuestion | null {
	if (map.toolSwitch && map.recording) return 'switch';
	if (map.borderQuestion?.at === 'end') return 'end';
	if (map.areaChoice) return 'side';
	return map.borderQuestion ? 'start' : null;
}

/** The fix is on and good enough to lay down a point. */
export function goodFix(gps: BarGps | undefined, now: number): boolean {
	return gps?.status === 'on' && gps.fix !== null && usable(gps.fix, now);
}

function isMeasuring({ tool }: BarMap): boolean {
	return tool === 'measure' || tool === 'path' || tool === 'area';
}

function areaName(corners: number): string {
	return `Ala · ${corners} ${corners === 1 ? 'punkt' : 'punkti'}`;
}

/** What to tap next (§5.2, the bar's own short hints). */
function hint(map: BarMap): string {
	const { tool } = map;
	if (tool === 'note') return map.canAddNote ? 'Puuduta märke kohta.' : 'Rohkem ei mahu.';
	if (tool === 'area') {
		if (map.areaPoints.length === 0) {
			return map.canStartArea ? 'Puuduta esimest nurka.' : 'Rohkem ei mahu.';
		}
		if (map.canEndAlongOutline) return 'Lõpeta samal piiril.';
		return map.canCloseArea ? 'Lõpeta esimesel nurgal.' : 'Puuduta järgmist nurka.';
	}
	if (map.linePoints.length === 0) {
		return map.canStartMeasurement ? 'Puuduta alguspunkti.' : 'Rohkem ei mahu.';
	}
	if (tool === 'measure') return 'Puuduta lõpp-punkti.';
	return lineFull(map) ? 'Joon on täis. Lõpeta.' : 'Puuduta järgmist punkti.';
}

function lineFull(map: BarMap): boolean {
	return map.tool === 'path' && !map.recording && map.linePoints.length >= MAX_LINE_POINTS;
}

/** The finished lines and areas: "2 mõõtmist · 1 ala". */
function counts({ measurements, areas }: BarMap): string {
	const parts: string[] = [];
	const lines = measurements.length;
	if (lines > 0) parts.push(`${lines} ${lines === 1 ? 'mõõtmine' : 'mõõtmist'}`);
	if (areas.length > 0) parts.push(`${areas.length} ala`);
	return parts.join(' · ');
}

type Warning = BarLine & { kind: WarningKind };

/** The first warning that applies, in the order of §5.2. */
function findWarning(input: BarInput, gpsOn: boolean, starting: boolean): Warning | null {
	const { map, gps, now } = input;
	const warn = (kind: WarningKind, text: string, tone: BarLine['tone'] = 'amber') => ({
		kind,
		text,
		tone
	});
	if (input.locked && map.recording) return warn('locked', MSG_FINISH_TRACK, 'red');
	if (map.dragBlocked || (map.tool === 'area' && input.refusal === 'sides')) {
		return warn('refused', 'Küljed ei tohi ristuda.', 'red');
	}
	if (map.tool === 'area' && input.refusal === 'border') {
		return warn('refused', 'Joon ei tohi piiri ületada.', 'red');
	}
	if (map.recording && map.trackFull) return warn('full', 'Rada on täis. Lõpeta.');
	if (gpsOn && gps) {
		const { status, fix } = gps;
		if (status === 'denied') return warn('denied', 'Asukoha luba puudub.');
		if (status === 'unavailable') return warn('unavailable', 'Asukohta ei leia.');
		// Before "● Alusta" the reason it waits says it.
		if (status === 'on' && fix && !starting) {
			if (now - fix.time > MAX_FIX_AGE) return warn('old', 'Asukoht puudub. Oota…');
			if (!usable(fix, now)) {
				return warn('poor', `Täpsus ±${Math.round(fix.accuracy)} m on halb.`);
			}
		}
	}
	if (input.questionHidden) return warn('question', 'Algpunkt piirile? ⌃');
	if (map.measurementsSaveError) return warn('save', map.measurementsSaveError, 'red');
	return null;
}

type Row = Pick<BarView, 'main' | 'mark' | 'buttons'> & { second: string | null };

/** The table of §5.2, the first match wins; without the warnings. */
function findRow(input: BarInput, gpsOn: boolean, trackReady: boolean): Row {
	const { map, gps, now, meters } = input;
	const row = (
		main: string,
		second: string | null = null,
		buttons: BarButton[] = [],
		mark: BarMark | null = null
	): Row => ({ main, second, buttons, mark });

	const good = goodFix(gps, now);
	const accuracy = good && gps?.fix ? `±${Math.round(gps.fix.accuracy)} m` : null;
	/** With GPS on: how good the fix is, or that there is none yet. */
	const position = accuracy ?? 'Otsin asukohta…';
	const length = formatDistance(meters, map.measureUnit);
	const drawnLine = map.tool === 'measure' ? 'Sirgjoon' : `Kokku ${length}`;
	const trackMark = map.paused ? 'paused' : 'recording';

	switch (openQuestion(map)) {
		case 'switch':
			return row(length, 'Rada on pooleli', [], trackMark);
		case 'end':
			if (map.recording) return row(length, 'Rada lõpeb', [], 'ended');
			if (map.tool === 'area') return row(areaName(map.areaPoints.length), 'Lõpp-punkt');
			return row(map.tool === 'measure' ? 'Sirgjoon' : length, 'Lõpp-punkt');
		case 'side':
			// The line's end is a point too, though not in `areaPoints` yet.
			return row(areaName(map.areaChoice!.points.length), 'Vali pool');
	}
	if (map.recording) {
		const word = map.paused
			? 'Peatatud'
			: ['Salvestan', accuracy].filter((part) => part !== null).join(' · ');
		return row(length, word, ['tap', map.paused ? 'resume' : 'pause', 'finish'], trackMark);
	}
	if (trackReady) {
		const wait =
			gps?.status === 'starting' || gps?.status === 'off'
				? 'Otsin asukohta…'
				: startBlocked(map, { status: gps!.status, good, busy: input.busy ?? false });
		const ready =
			gps?.screenLock === 'none'
				? 'Pole alustatud. Hoia ekraan sees, muidu GPS peatub.'
				: `Pole alustatud · ${position}`;
		return row('Rada', wait ?? ready, ['start']);
	}
	if (map.tool === 'area' && map.areaPoints.length > 0) {
		const main = areaName(map.areaPoints.length);
		return gpsOn ? row(main, position, ['tap', 'undo']) : row(main, hint(map), ['undo']);
	}
	if (isMeasuring(map) && map.linePoints.length > 0) {
		const several = map.tool === 'path';
		if (gpsOn) {
			const second = lineFull(map) ? hint(map) : position;
			return row(drawnLine, second, several ? ['tap', 'undo', 'finish'] : ['tap', 'undo']);
		}
		return row(drawnLine, hint(map), several ? ['finish', 'undo'] : ['undo']);
	}
	if (gpsOn) return row(hint(map), position, ['tap']);
	if (map.tool !== 'select') return row(hint(map));
	return row(counts(map) || 'Mõõtmine');
}

/** What the bar shows now. */
export function barView(input: BarInput): BarView {
	const { map, gps, saved } = input;
	const gpsOn = map.gpsMode && isMeasuring(map) && !!gps?.supported && gps.secure;
	const trackReady = gpsOn && map.tool === 'path' && map.gpsTrack && !map.recording;
	const { second, ...row } = findRow(input, gpsOn, trackReady);
	const warning = findWarning(input, gpsOn, trackReady);

	let note: BarLine | null = warning && { text: warning.text, tone: warning.tone };
	if (saved != null && !map.recording && !['refused', 'locked'].includes(warning?.kind ?? '')) {
		// For a few seconds, before anything that lasts.
		note = { text: `Salvestatud: ${formatDistance(saved, map.measureUnit)}`, tone: 'saved' };
	} else if (note === null && row.buttons.includes('finish') && map.recording) {
		if (!map.canFinishLine) note = plain('Kõnni veel veidi.');
	}

	let lines = second === null ? [] : [plain(second)];
	if (note) {
		// An open track keeps its word (without the accuracy, for room) and says the rest under it.
		lines = map.recording && second !== null ? [plain(second.split(' · ')[0]), note] : [note];
	}
	const tone =
		!map.recording || row.mark === 'ended' ? 'plain' : map.paused ? 'paused' : 'recording';
	return { ...row, lines, tone, warning: warning?.kind ?? null };
}

/** The pill (§5.4): the most important number, else "Mõõtmine". */
export function pillView(
	map: BarMap,
	meters: number
): Pick<BarView, 'main' | 'mark' | 'tone'> & { label: string } {
	const length = formatDistance(meters, map.measureUnit);
	if (map.recording) {
		return map.paused
			? { main: length, mark: 'paused', tone: 'paused', label: `Rada on peatatud, ${length}` }
			: { main: length, mark: 'recording', tone: 'recording', label: `Rada salvestub, ${length}` };
	}
	let main = 'Mõõtmine';
	if (map.tool === 'area' && map.areaPoints.length > 0) main = areaName(map.areaPoints.length);
	else if (map.tool === 'path' && map.linePoints.length > 0) main = `Kokku ${length}`;
	else if (map.tool === 'measure' && map.linePoints.length > 0) main = 'Sirgjoon';
	return { main, mark: null, tone: 'plain', label: main };
}
