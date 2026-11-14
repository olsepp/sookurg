/**
 * Enhance the tables of a rendered assistant answer, in the DOM (spec 05 §6, §7):
 * - every table scrolls sideways inside its own box;
 * - a long table shows its first `COLLAPSED_ROWS` body rows, with a button to show all;
 * - in stand tables, first-column cells that name a known stand become stand links.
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

const SCROLL_CLASS = 'table-scroll';
const TOGGLE_CLASS = 'table-toggle';
const LINK_CLASS = 'stand-link';

export function enhanceTables(container: HTMLElement, options: EnhanceOptions): void {
	container.querySelectorAll('table').forEach((table, index) => {
		const wrapper = wrap(table);
		collapse(table, wrapper, index, options);
		linkStands(table, options.standNames);
	});
}

/** What a click inside the container asks for, if anything. */
export type TableAction = { type: 'stand'; name: string } | { type: 'toggle'; index: number };

export function tableAction(target: EventTarget | null): TableAction | null {
	if (!(target instanceof Element)) return null;
	const link = target.closest<HTMLElement>(`button.${LINK_CLASS}`);
	if (link?.dataset.stand) return { type: 'stand', name: link.dataset.stand };
	const toggle = target.closest<HTMLElement>(`button.${TOGGLE_CLASS}`);
	if (toggle?.dataset.table) return { type: 'toggle', index: Number(toggle.dataset.table) };
	return null;
}

/** The table in a sideways-scrolling box (added once). */
function wrap(table: HTMLTableElement): HTMLElement {
	const parent = table.parentElement!;
	if (parent.classList.contains(SCROLL_CLASS)) return parent;
	const wrapper = document.createElement('div');
	wrapper.className = `${SCROLL_CLASS} overflow-x-auto`;
	parent.insertBefore(wrapper, table);
	wrapper.append(table);
	return wrapper;
}

function collapse(
	table: HTMLTableElement,
	wrapper: HTMLElement,
	index: number,
	{ collapse, expanded }: EnhanceOptions
): void {
	const rows = bodyRows(table);
	const long = collapse && rows.length > COLLAPSED_ROWS;
	const open = expanded.has(index);
	rows.forEach((row, i) => (row.hidden = long && !open && i >= COLLAPSED_ROWS));

	let toggle = wrapper.nextElementSibling;
	if (!(toggle instanceof HTMLButtonElement && toggle.classList.contains(TOGGLE_CLASS))) {
		toggle = null;
	}
	if (!long) {
		toggle?.remove();
		return;
	}
	if (!toggle) {
		toggle = document.createElement('button');
		const button = toggle as HTMLButtonElement;
		button.type = 'button';
		button.className = `${TOGGLE_CLASS} not-prose -mt-4 mb-4 text-sm font-medium text-emerald-800 hover:underline`;
		wrapper.after(button);
	}
	const button = toggle as HTMLButtonElement;
	button.dataset.table = String(index);
	button.textContent = open ? 'Näita vähem' : `Näita kõiki (${rows.length})`;
	button.setAttribute('aria-expanded', String(open));
}

/**
 * Stand links: only in tables whose first header starts with "eraldis", only in the first
 * column (the same digits appear in other columns), only for exact stand names.
 */
function linkStands(table: HTMLTableElement, names: ReadonlySet<string> | null): void {
	const header = table.tHead?.rows[0]?.cells[0]?.textContent ?? '';
	const standTable = header.trim().toLowerCase().startsWith('eraldis');

	for (const row of bodyRows(table)) {
		const cell = row.cells[0];
		if (!cell) continue;
		const link = cell.querySelector<HTMLButtonElement>(`button.${LINK_CLASS}`);
		const name = (link?.dataset.stand ?? cell.textContent ?? '').trim();
		const wanted = standTable && names !== null && names.has(name);

		if (wanted && !link) {
			const button = document.createElement('button');
			button.type = 'button';
			button.className = `${LINK_CLASS} cursor-pointer font-medium text-emerald-800 underline decoration-emerald-800/40 underline-offset-2 hover:decoration-emerald-800`;
			button.dataset.stand = name;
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
