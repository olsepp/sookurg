/** Tailwind classes shared by the map panel and its "Mõõtmine" box. */
export const FOCUS_CLASS =
	'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-emerald-700';

export const CHECKBOX_CLASS =
	'size-4 cursor-pointer rounded border-stone-400 text-emerald-700 transition-colors focus:ring-emerald-700 disabled:cursor-default disabled:border-stone-300';

/** The ✕ of a list row or chip. */
export const REMOVE_CLASS = `rounded px-1.5 text-stone-400 transition-colors hover:bg-white hover:text-stone-800 ${FOCUS_CLASS}`;

/** A small button in the box or a popup. */
export const BOX_BUTTON_CLASS = `rounded-md bg-white px-2 py-0.5 font-medium text-stone-700 shadow-xs ring-1 ring-stone-300 transition-colors ring-inset hover:bg-stone-50 hover:text-stone-900 ${FOCUS_CLASS}`;

/** The same for a thumb, without its height (spec 16 §5.3: 40 px, in a question 44 px). */
export const TOUCH_BUTTON_CLASS = `rounded-lg bg-white px-3.5 text-sm font-medium text-stone-800 ring-1 ring-stone-300 transition-colors ring-inset hover:bg-stone-50 ${FOCUS_CLASS}`;
