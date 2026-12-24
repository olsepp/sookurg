/**
 * Why the GPS buttons can't be pressed now: shown as their titles, and beside "Alusta". Shared
 * by the "Mõõtmine" box and the phone's bar (spec 16 §10).
 */
import type { GpsStatus } from './gps.svelte';
import { MAX_LINE_POINTS } from './measure';
import type { MapState } from './state.svelte';

export const MSG_WAIT_FIX = 'Ootan täpset asukohta.';
const MSG_ANSWER_FIRST = 'Vasta enne piiri küsimusele.';
const MSG_NO_ROOM = 'Rohkem mõõtmisi ei mahu.';
const MSG_LINE_FULL = `Kõige rohkem ${MAX_LINE_POINTS} punkti. Lõpeta joon.`;

/** What the reasons depend on; a `MapState` is one. */
export type TapState = Pick<
	MapState,
	| 'tool'
	| 'borderQuestion'
	| 'areaChoice'
	| 'recording'
	| 'canPinTrackPoint'
	| 'areaPoints'
	| 'canStartArea'
	| 'linePoints'
	| 'canStartMeasurement'
>;
export type StartState = Pick<MapState, 'borderQuestion' | 'canStartTrack' | 'linePoints'>;

/** Why "Lisa punkt" can't add a point now; null when it can. `good`: the fix is usable. */
export function tapBlocked(map: TapState, good: boolean): string | null {
	if (!good) return MSG_WAIT_FIX;
	if (map.borderQuestion?.at === 'end') return MSG_ANSWER_FIRST;
	if (map.areaChoice) return 'Vali enne, kumb pool jääb alaks.';
	if (map.recording) {
		return map.canPinTrackPoint ? null : 'Rohkem käsitsi punkte joonele ei mahu. Lõpeta joon.';
	}
	if (map.tool === 'area') {
		return map.areaPoints.length === 0 && !map.canStartArea ? 'Rohkem alasid ei mahu.' : null;
	}
	if (map.linePoints.length === 0) return map.canStartMeasurement ? null : MSG_NO_ROOM;
	return map.tool === 'path' && map.linePoints.length >= MAX_LINE_POINTS ? MSG_LINE_FULL : null;
}

/** Why "Alusta" can't start a track now; null when it can. `busy`: an answer streams. */
export function startBlocked(
	map: StartState,
	{ status, good, busy }: { status: GpsStatus; good: boolean; busy: boolean }
): string | null {
	if (status === 'denied') return 'Asukoha luba puudub.';
	if (status === 'unavailable') return 'Asukohta ei leia.';
	if (!good) return MSG_WAIT_FIX;
	if (busy) return 'Ootan vastust.';
	if (map.borderQuestion?.at === 'end') return MSG_ANSWER_FIRST;
	if (map.canStartTrack) return null;
	return map.linePoints.length > 0 ? MSG_LINE_FULL : MSG_NO_ROOM;
}
