import type { StandProperties } from '../chat/types';
import type { StandComposition, StandSpecies } from './api';
import {
	groupOf,
	NOTIFICATION_GROUPS,
	type NotificationFeature,
	type NotificationProperties
} from './notifications';
import { PROTECTION_KINDS, type ProtectionFeature, type ProtectionProperties } from './protection';
import { formatHectares } from './species';

/** What the map popups show: plain text, built here so it can be tested without a map. */

const NUMBER = new Intl.NumberFormat('et-EE', { maximumFractionDigits: 1 });
const WHOLE = new Intl.NumberFormat('et-EE', { maximumFractionDigits: 0 });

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

/**
 * One protected area, zone, object, species site or compensation zone in the protection popup
 * (spec 08 §8.4, spec 09 §7.2).
 */
export interface ProtectionRow {
	/** Bold: the label and the name, e.g. "Sihtkaitsevöönd: Luitemaa LKA, Luidete skv.". */
	title: string;
	/** E.g. "Luitemaa looduskaitseala · hooldatav · KLO1000282 · katab 36,4 % katastriüksusest". */
	detail: string;
}

/** What the protection was measured against: the map's scope. */
export type ProtectionLand = 'unit' | 'property';

/**
 * "Rändrahn: Tõllukivi"; the label alone without a name. A species site: the species
 * ("Väike-kärbsenäpp"); a compensation zone: "Sihtkaitsevöönd · Natura metsatoetus 2026".
 * Also the stand popup's lines.
 */
export function protectionTitle(props: ProtectionProperties): string {
	const label = capitalize(props.label);
	if (props.kind === 'species_site') return label; // its name is the species, as the label
	if (props.kind === 'compensation_zone') return props.name ? `${label} · ${props.name}` : label;
	return props.name ? `${label}: ${props.name}` : label;
}

/** "2022-04-19" -> "19.04.2022"; a year alone stays a year (a species site's observation). */
export function estonianDate(date: string): string {
	const [year, month, day] = date.split('-');
	return month && day ? `${day}.${month}.${year}` : date;
}

/**
 * How the feature lies against the land: "katab 7,1 % kinnistust", "asub katastriüksusel"
 * (a point, or less than 0,1 %), "piirneb", "20 m kaugusel".
 */
export function relationText(props: ProtectionProperties, land: ProtectionLand): string {
	switch (props.relation) {
		case 'overlaps':
			if (props.overlap_pct > 0) {
				const of = land === 'unit' ? 'katastriüksusest' : 'kinnistust';
				return `katab ${NUMBER.format(props.overlap_pct)} % ${of}`;
			}
			return land === 'unit' ? 'asub katastriüksusel' : 'asub kinnistul';
		case 'borders':
			return 'piirneb';
		case 'nearby':
			return `${NUMBER.format(props.distance_m)} m kaugusel`;
	}
}

/**
 * The protection popup's rows for the features under the pointer, in spec 08 §5.1's order
 * (smallest first). `all` is the whole loaded layer: an object's zone width comes from its
 * zone, a feature of its own.
 */
export function protectionRows(
	features: readonly ProtectionFeature[],
	land: ProtectionLand,
	all: readonly ProtectionFeature[] = features
): ProtectionRow[] {
	return sortByKind(features).map(({ properties: props }) => {
		const parts: string[] = [];
		if (props.kind === 'object') {
			const width = zoneWidth(props, all);
			if (width !== null) parts.push(`kaitsetsoon ${NUMBER.format(width)} m`);
		} else if (props.kind === 'object_zone') {
			if (props.protected_area) parts.push(props.protected_area);
			if (typeof props.zone_width_m === 'number') {
				parts.push(`${NUMBER.format(props.zone_width_m)} m`);
			}
		} else if (props.kind === 'key_habitat') {
			if (props.habitat_type) parts.push(props.habitat_type);
			if (typeof props.contract === 'boolean') {
				parts.push(props.contract ? 'kehtiv leping' : 'lepingut pole');
			}
		} else if (props.kind === 'species_site') {
			// spec 09 §7.2: "Ficedula parva · linnud · III kategooria · vaadeldud 19.04.2022"
			if (props.species_latin) parts.push(props.species_latin);
			if (props.taxon) parts.push(props.taxon);
			parts.push('III kategooria');
			if (props.observed) parts.push(`vaadeldud ${estonianDate(props.observed)}`);
		} else if (props.kind === 'compensation_zone') {
			if (props.area_type) parts.push(props.area_type);
			if (props.in_listed_area === false) parts.push('ei ole avalikel kaitsealade kihtidel');
		} else {
			// Zones: their kaitseala, and a strict zone's type.
			if (props.protected_area) parts.push(props.protected_area);
			if (props.zone) parts.push(props.zone);
		}
		if (props.code) parts.push(props.code);
		parts.push(relationText(props, land));
		return { title: protectionTitle(props), detail: parts.join(' · ') };
	});
}

/** The stand popup's "Looduskaitse" lines: label and name, smallest first. */
export function protectionLines(features: readonly ProtectionFeature[]): string[] {
	return sortByKind(features).map((feature) => protectionTitle(feature.properties));
}

function sortByKind(features: readonly ProtectionFeature[]): ProtectionFeature[] {
	const rank = (f: ProtectionFeature) => PROTECTION_KINDS.indexOf(f.properties.kind);
	return [...features].sort((a, b) => rank(a) - rank(b)); // stable: ties keep their order
}

/** An object's zone width, from the loaded zone whose `protected_area` is the object's name. */
function zoneWidth(object: ProtectionProperties, all: readonly ProtectionFeature[]): number | null {
	if (!object.name) return null;
	const zone = all.find(
		(f) => f.properties.kind === 'object_zone' && f.properties.protected_area === object.name
	);
	return zone?.properties.zone_width_m ?? null;
}

/** One forest notification in the notification popup (spec 13 §8.4). */
export interface NotificationBlock {
	/** Bold: "Lageraie · eraldis 7"; the work type alone without a stand. */
	title: string;
	/** "0,58 ha · 398 m³"; the volume only when known. Empty when neither is. */
	amount: string;
	/** "Kehtib 12.10.2028-ni · otsus 13.10.2026"; missing parts are left out. */
	validity: string;
	/** "Teatis nr 50001248681"; empty without a number. */
	number: string;
}

/** The popup's and its section's heading: "Metsateatis", or "Metsateatised" for several. */
export function notificationHeading(count: number): string {
	return count > 1 ? 'Metsateatised' : 'Metsateatis';
}

/** "Lageraie"; the code without a name, "Metsateatis" without either. */
function workType(props: NotificationProperties): string {
	return capitalize(props.work_type || props.work_code || 'Metsateatis');
}

/** "Kehtib 12.10.2028-ni"; empty without a date. */
function validUntil(props: NotificationProperties, verb: string): string {
	return props.valid_until ? `${verb} ${estonianDate(props.valid_until)}-ni` : '';
}

/** The notification popup's blocks for the notifications under the pointer (spec 13 §8.4). */
export function notificationBlocks(features: readonly NotificationFeature[]): NotificationBlock[] {
	return sortNotifications(features).map(({ properties: props }) => {
		const amount: string[] = [];
		if (typeof props.area_ha === 'number') amount.push(formatHectares(props.area_ha));
		if (typeof props.volume_m3 === 'number') amount.push(`${WHOLE.format(props.volume_m3)} m³`);
		const validity = [validUntil(props, 'Kehtib')];
		if (props.decided) validity.push(`otsus ${estonianDate(props.decided)}`);
		const title = workType(props);
		return {
			title: props.stand ? `${title} · eraldis ${props.stand}` : title,
			amount: amount.join(' · '),
			validity: capitalize(validity.filter(Boolean).join(' · ')),
			number: props.number ? `Teatis nr ${props.number}` : ''
		};
	});
}

/** The stand popup's "Metsateatis" lines: "Lageraie, kehtib 12.10.2028-ni". */
export function notificationLines(features: readonly NotificationFeature[]): string[] {
	return sortNotifications(features).map(({ properties: props }) =>
		[workType(props), validUntil(props, 'kehtib')].filter(Boolean).join(', ')
	);
}

/** In legend order (clear-cuts first), then by number, so a point reads the same each time. */
function sortNotifications(features: readonly NotificationFeature[]): NotificationFeature[] {
	const rank = (f: NotificationFeature) => NOTIFICATION_GROUPS.indexOf(groupOf(f.properties.group));
	return [...features].sort(
		(a, b) =>
			rank(a) - rank(b) || (a.properties.number ?? '').localeCompare(b.properties.number ?? '')
	);
}

function capitalize(text: string): string {
	return text.charAt(0).toUpperCase() + text.slice(1);
}
