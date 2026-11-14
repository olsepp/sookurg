import type { StandProperties } from '../chat/types';
import type { StandComposition, StandSpecies } from './api';
import { formatHectares } from './species';

/** What the stand popup shows: plain text, built here so it can be tested without a map. */

const NUMBER = new Intl.NumberFormat('et-EE', { maximumFractionDigits: 1 });

/** "mänd · 1,10 ha" from the stand's map properties; missing parts are left out. */
export function standSummary(props: Partial<StandProperties>): string {
	const parts: string[] = [];
	if (props.main_species) parts.push(props.main_species);
	if (typeof props.area_ha === 'number') parts.push(formatHectares(props.area_ha));
	return parts.join(' · ');
}

/**
 * "mänd 70 % · 65 a · 22 m"; missing values are left out. Shares are whole percents, so a
 * share of 0 is a species present below 1 % (e.g. one old tree): "< 1 %".
 */
export function speciesLine(row: StandSpecies): string {
	const parts: string[] = [];
	const name = row.species ?? 'teadmata';
	const share = row.share_pct;
	if (typeof share !== 'number') parts.push(name);
	else parts.push(`${name} ${share === 0 ? '< 1' : NUMBER.format(share)} %`);
	if (typeof row.age === 'number') parts.push(`${NUMBER.format(row.age)} a`);
	if (typeof row.height_m === 'number') parts.push(`${NUMBER.format(row.height_m)} m`);
	return parts.join(' · ');
}

export interface PopupStorey {
	/** E.g. "Esimene rinne · 7MA3KU". */
	heading: string;
	species: string[];
}

/** The storeys of a composition, ready to show. */
export function popupStoreys(composition: StandComposition): PopupStorey[] {
	return composition.storeys.map((storey) => {
		// Register names fit before "rinne": "esimene", "järelkasvu", "põõsa". "-" is a stand
		// not divided into storeys (e.g. a young stand): its composition, not a storey.
		const known = storey.storey && storey.storey !== '-';
		const name = known ? `${capitalize(storey.storey!)} rinne` : 'Koosseis';
		return {
			heading: storey.composition ? `${name} · ${storey.composition}` : name,
			species: storey.species.map(speciesLine)
		};
	});
}

/** "Keskmine vanus 98 a · inventeeritud 01.01.2012"; empty if neither is known. */
export function compositionFooter(composition: StandComposition): string {
	const parts: string[] = [];
	if (typeof composition.mean_age === 'number') {
		parts.push(`Keskmine vanus ${NUMBER.format(composition.mean_age)} a`);
	}
	if (composition.inventory_date) {
		const [year, month, day] = composition.inventory_date.split('-');
		parts.push(`inventeeritud ${day}.${month}.${year}`);
	}
	const text = parts.join(' · ');
	return capitalize(text);
}

function capitalize(text: string): string {
	return text.charAt(0).toUpperCase() + text.slice(1);
}
