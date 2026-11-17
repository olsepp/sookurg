/**
 * Enhance the tables of a rendered assistant answer, in the DOM (spec 05 §6, §7):
 * - every table scrolls sideways inside its own box;
 * - a long table shows its first `COLLAPSED_ROWS` body rows, with a button to show all;
 * - in stand tables, the stand column's cells that name a known stand become stand links.
 *
 * Idempotent: it can run again on the same DOM with other options (a parcel change, a table
 * expanded), and also on fresh HTML after a re-render. Clicks are not handled here: the
 * container delegates them, see `tableAction`.
 */

export const COLLAPSED_ROWS = 10;

export interface EnhanceOptions {
	/** Collapse long tables. Off while the answer streams: the table is still growing. */
	collapse: boolean;
	/** Indexes of the tables the user expanded. */
	expanded: ReadonlySet<number>;
	/** Stand names that may become links; null = no links. */
	standNames: ReadonlySet<string> | null;
}

const FRAME_CLASS = 'table-frame';
const SCROLL_CLASS = 'table-scroll';
const TOGGLE_CLASS = 'table-toggle';
const LINK_CLASS = 'stand-link';

export function enhanceTables(container: HTMLElement, options: EnhanceOptions): void {
	container.querySelectorAll('table').forEach((table, index) => {
		const frame = wrap(table);
		collapse(table, frame, index, options);
		linkStands(table, options.standNames);
	});
}

/** What a click inside the container asks for, if anything. */
export type TableAction =
	/** `cadastralId`: the row's unit, in a property's stand table; otherwise undefined. */
	{ type: 'stand'; name: string; cadastralId?: string } | { type: 'toggle'; index: number };

export function tableAction(target: EventTarget | null): TableAction | null {
	if (!(target instanceof Element)) return null;
	const link = target.closest<HTMLElement>(`button.${LINK_CLASS}`);
	if (link?.dataset.stand) {
		const { stand: name, cadastralId } = link.dataset;
		return cadastralId ? { type: 'stand', name, cadastralId } : { type: 'stand', name };
	}
	const toggle = target.closest<HTMLElement>(`button.${TOGGLE_CLASS}`);
	if (toggle?.dataset.table) return { type: 'toggle', index: Number(toggle.dataset.table) };
	return null;
}

/**
 * The table in a framed box (added once): the frame holds a sideways-scrolling box with the
 * table, and the "show all" button as its footer when there is one.
 */
function wrap(table: HTMLTableElement): HTMLElement {
	const parent = table.parentElement!;
	if (parent.classList.contains(SCROLL_CLASS)) return parent.parentElement!;
	const frame = document.createElement('div');
	frame.className = `${FRAME_CLASS} my-4 overflow-hidden rounded-xl border border-stone-200 bg-white`;
	const scroll = document.createElement('div');
	scroll.className = `${SCROLL_CLASS} overflow-x-auto`;
	parent.insertBefore(frame, table);
	frame.append(scroll);
	scroll.append(table);
	return frame;
}

function collapse(
	table: HTMLTableElement,
	frame: HTMLElement,
	index: number,
	{ collapse, expanded }: EnhanceOptions
): void {
	const rows = bodyRows(table);
	const long = collapse && rows.length > COLLAPSED_ROWS;
	const open = expanded.has(index);
	rows.forEach((row, i) => (row.hidden = long && !open && i >= COLLAPSED_ROWS));

	let toggle = frame.querySelector<HTMLButtonElement>(`:scope > button.${TOGGLE_CLASS}`);
	if (!long) {
		toggle?.remove();
		return;
	}
	if (!toggle) {
		toggle = document.createElement('button');
		toggle.type = 'button';
		toggle.className = `${TOGGLE_CLASS} block w-full border-t border-stone-200 bg-stone-50 px-3 py-2 text-sm font-medium text-emerald-800 hover:bg-stone-100 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-emerald-700`;
		frame.append(toggle);
	}
	toggle.dataset.table = String(index);
	toggle.textContent = open ? 'Näita vähem' : `Näita kõiki (${rows.length})`;
	toggle.setAttribute('aria-expanded', String(open));
}

/**
 * Stand links, only for exact stand names, and only in a stand table: its first column
 * header starts with "eraldis", or, in a property's stand table (spec 07 §9.2), the first is
 * "Katastriüksus" and the second starts with "eraldis". Only that column links (the same
 * digits appear in other columns). In a property's table each link carries its row's
 * cadastral number, since the same stand name can be in two of the property's units.
 */
function linkStands(table: HTMLTableElement, names: ReadonlySet<string> | null): void {
	const headers = Array.from(table.tHead?.rows[0]?.cells ?? [], (cell) =>
		(cell.textContent ?? '').trim().toLowerCase()
	);
	const unitColumn = headers[0]?.startsWith('katastriüksus') ? 0 : -1;
	const standColumn = headers[unitColumn + 1]?.startsWith('eraldis') ? unitColumn + 1 : -1;

	for (const row of bodyRows(table)) {
		const cell = standColumn >= 0 ? row.cells[standColumn] : row.cells[0];
		if (!cell) continue;
		const link = cell.querySelector<HTMLButtonElement>(`button.${LINK_CLASS}`);
		const name = (link?.dataset.stand ?? cell.textContent ?? '').trim();
		const wanted = standColumn >= 0 && names !== null && names.has(name);
		const unit = unitColumn >= 0 ? (row.cells[unitColumn]?.textContent ?? '').trim() : '';

		if (wanted && !link) {
			const button = document.createElement('button');
			button.type = 'button';
			button.className = `${LINK_CLASS} cursor-pointer font-medium text-emerald-800 underline decoration-emerald-800/40 underline-offset-2 hover:decoration-emerald-800`;
			button.dataset.stand = name;
			if (unit) button.dataset.cadastralId = unit;
			button.title = 'Näita kaardil';
			button.textContent = name;
			cell.replaceChildren(button);
		} else if (!wanted && link) {
			cell.replaceChildren(name);
		}
	}
}

function bodyRows(table: HTMLTableElement): HTMLTableRowElement[] {
	return Array.from(table.tBodies).flatMap((body) => Array.from(body.rows));
}
