import type { ConversationSummary } from './api';

export interface DateGroup {
	label: 'Täna' | 'Eile' | 'Viimased 7 päeva' | 'Varem';
	items: ConversationSummary[];
}

/**
 * Group the list by `updated_at` in local time: today, yesterday, the 7 days before today
 * (not counting yesterday), and older. Keeps the order within a group; leaves out empty
 * groups. A time in the future (clock skew) counts as today.
 */
export function groupByDate(items: ConversationSummary[], now: Date | number): DateGroup[] {
	const day = new Date(now);
	const today = startOfDay(day, 0);
	const yesterday = startOfDay(day, -1);
	const weekAgo = startOfDay(day, -7);

	const groups: DateGroup[] = [
		{ label: 'Täna', items: [] },
		{ label: 'Eile', items: [] },
		{ label: 'Viimased 7 päeva', items: [] },
		{ label: 'Varem', items: [] }
	];
	for (const item of items) {
		const time = Date.parse(item.updated_at);
		const index = time >= today ? 0 : time >= yesterday ? 1 : time >= weekAgo ? 2 : 3;
		groups[index].items.push(item);
	}
	return groups.filter((group) => group.items.length > 0);
}

/** Local midnight `days` days from `now` (calendar days, so DST changes don't matter). */
function startOfDay(now: Date, days: number): number {
	return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days).getTime();
}
