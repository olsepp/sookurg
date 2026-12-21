import { describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import type { ConversationSummary, HistoryApi } from '#lib/history/api.js';
import { HistoryStore } from '#lib/history/store.svelte.js';
import HistorySidebar from './HistorySidebar.svelte';

const USER = { id: 'u1', email: 'oliver@example.ee' };
// Sunday 15 November 2026, 12:00 local time.
const NOW = new Date(2026, 10, 15, 12).getTime();

function item(id: string, title: string, daysAgo: number): ConversationSummary {
	const time = new Date(NOW - daysAgo * 24 * 3600 * 1000).toISOString();
	return { id, title, created_at: time, updated_at: time };
}

const ITEMS = [
	item('a', 'Räägi katastriüksusest 21401:001:0123', 0),
	item('b', 'Mis on boniteet?', 1),
	item('c', 'Katastriüksus 10501:001:0003', 30)
];

function setup(
	props: Partial<{
		user: typeof USER | null;
		status: 'unknown' | 'ready' | 'unavailable';
		currentId: string | null;
		locked: boolean;
	}> = {},
	api: Partial<HistoryApi> = {}
) {
	const fullApi: HistoryApi = {
		listConversations: async () => ITEMS,
		getConversation: async () => {
			throw new Error('not used');
		},
		renameConversation: vi.fn(async (id: string, title: string) => ({
			...ITEMS.find((i) => i.id === id)!,
			title
		})),
		deleteConversation: vi.fn(async () => {}),
		deleteAllConversations: vi.fn(async () => {}),
		deleteLastTurn: async () => {},
		saveMeasurements: async () => {},
		openMapInConversation: async () => {
			throw new Error('not used');
		},
		...api
	};
	const history = new HistoryStore(fullApi);
	history.items = [...ITEMS];
	const handlers = {
		onnewchat: vi.fn(),
		onselect: vi.fn(),
		onlogout: vi.fn(),
		oncurrentdeleted: vi.fn()
	};
	const screen = render(HistorySidebar, {
		props: {
			history,
			user: USER,
			status: 'ready',
			currentId: null,
			now: NOW,
			...handlers,
			...props
		}
	});
	return { screen, history, api: fullApi, ...handlers };
}

describe('HistorySidebar', () => {
	it('lists the chats grouped by date, as links', async () => {
		const { screen } = setup();
		const s = await screen;
		const headings = s.container.querySelectorAll('h3');
		expect(Array.from(headings, (h) => h.textContent?.trim())).toEqual(['Täna', 'Eile', 'Varem']);
		await expect
			.element(s.getByRole('link', { name: 'Mis on boniteet?' }))
			.toHaveAttribute('href', '/c/b');
		await expect.element(s.getByText('oliver@example.ee')).toBeVisible();
	});

	it('marks the current chat', async () => {
		const s = await setup({ currentId: 'b' }).screen;
		await expect
			.element(s.getByRole('link', { name: 'Mis on boniteet?' }))
			.toHaveAttribute('aria-current', 'page');
		await expect
			.element(s.getByRole('link', { name: 'Räägi katastriüksusest 21401:001:0123' }))
			.not.toHaveAttribute('aria-current');
	});

	it('renames with Enter', async () => {
		const { screen, api, history } = setup();
		const s = await screen;
		await s.getByRole('button', { name: 'Nimeta ümber' }).nth(1).click();

		const input = s.getByRole('textbox', { name: 'Vestluse uus nimi' });
		await expect.element(input).toHaveValue('Mis on boniteet?');
		await input.fill('Boniteedi küsimus');
		await userEvent.keyboard('{Enter}');

		await expect.element(s.getByRole('link', { name: 'Boniteedi küsimus' })).toBeVisible();
		expect(api.renameConversation).toHaveBeenCalledWith('b', 'Boniteedi küsimus');
		expect(history.items[1].title).toBe('Boniteedi küsimus');
	});

	it('cancels a rename with Escape', async () => {
		const { screen, api } = setup();
		const s = await screen;
		await s.getByRole('button', { name: 'Nimeta ümber' }).first().click();
		const input = s.getByRole('textbox', { name: 'Vestluse uus nimi' });
		await input.fill('Midagi muud');
		await userEvent.keyboard('{Escape}');

		await expect.element(input).not.toBeInTheDocument();
		await expect
			.element(s.getByRole('link', { name: 'Räägi katastriüksusest 21401:001:0123' }))
			.toHaveFocus();
		expect(api.renameConversation).not.toHaveBeenCalled();
	});

	it('asks before deleting; "Ei" keeps the chat', async () => {
		const { screen, api } = setup();
		const s = await screen;
		await s.getByRole('button', { name: 'Kustuta', exact: true }).nth(2).click();
		await expect.element(s.getByText('Kustuta?')).toBeVisible();
		await expect.element(s.getByRole('button', { name: 'Ei' })).toHaveFocus();

		await s.getByRole('button', { name: 'Ei' }).click();
		await expect.element(s.getByText('Kustuta?')).not.toBeInTheDocument();
		expect(api.deleteConversation).not.toHaveBeenCalled();
	});

	it('"Jah" deletes; deleting the open chat tells the parent', async () => {
		const { screen, api, oncurrentdeleted } = setup({ currentId: 'a' });
		const s = await screen;
		await s.getByRole('button', { name: 'Kustuta', exact: true }).first().click();
		await s.getByRole('button', { name: 'Jah' }).click();

		await expect
			.element(s.getByRole('link', { name: 'Räägi katastriüksusest 21401:001:0123' }))
			.not.toBeInTheDocument();
		expect(api.deleteConversation).toHaveBeenCalledWith('a');
		expect(oncurrentdeleted).toHaveBeenCalledOnce();
	});

	it('deletes all after the confirm dialog', async () => {
		const { screen, api, history } = setup();
		const s = await screen;
		await s.getByRole('button', { name: 'Kustuta kõik vestlused' }).click();
		await expect
			.element(s.getByText('Kas kustutada kõik vestlused? Seda ei saa tagasi võtta.'))
			.toBeVisible();
		await s.getByRole('button', { name: 'Kustuta kõik', exact: true }).click();

		await expect.element(s.getByText('Salvestatud vestlusi veel pole.')).toBeVisible();
		expect(api.deleteAllConversations).toHaveBeenCalledOnce();
		expect(history.items).toEqual([]);
	});

	it('says when a search finds nothing', async () => {
		const { screen, history } = setup();
		history.items = [];
		history.listedQuery = 'kuusk';
		await expect.element((await screen).getByText('Ühtegi vestlust ei leitud.')).toBeVisible();
	});

	it('logged out: the login prompt, no list', async () => {
		const s = await setup({ user: null }).screen;
		await expect
			.element(s.getByRole('link', { name: 'Logi sisse' }))
			.toHaveAttribute('href', '/login');
		await expect
			.element(s.getByRole('link', { name: 'Loo konto' }))
			.toHaveAttribute('href', '/register');
		expect(s.container.querySelector('nav')).toBeNull();
		expect(s.container.textContent).not.toContain('Kustuta kõik vestlused');
	});

	it('database down: says the history is unavailable', async () => {
		const s = await setup({ user: null, status: 'unavailable' }).screen;
		await expect.element(s.getByText('Vestluste ajalugu pole hetkel saadaval.')).toBeVisible();
		expect(s.container.querySelector('nav')).toBeNull();
	});
});

describe('HistorySidebar while locked (spec 15 §7.4)', () => {
	const LOCKED = 'Rada salvestub. Lõpeta rada enne.';

	it('disables every link and action, with the reason', async () => {
		const { screen, onnewchat, onlogout } = setup({ locked: true });
		const s = await screen;
		for (const name of ['Uus vestlus', 'Kustuta kõik vestlused', 'Logi välja']) {
			await expect.element(s.getByRole('button', { name })).toBeDisabled();
			await expect.element(s.getByRole('button', { name })).toHaveAttribute('title', LOCKED);
		}
		for (const button of s.getByRole('button', { name: 'Nimeta ümber' }).all()) {
			await expect.element(button).toBeDisabled();
		}
		for (const button of s.getByRole('button', { name: 'Kustuta', exact: true }).all()) {
			await expect.element(button).toBeDisabled();
		}
		await expect.element(s.getByRole('searchbox')).toBeDisabled();
		// The chats are no links now: no href, marked disabled.
		expect(s.getByRole('link').elements()).toHaveLength(0);
		const row = s.getByText('Mis on boniteet?').element();
		expect(row.getAttribute('href')).toBeNull();
		expect(row.getAttribute('aria-disabled')).toBe('true');
		expect(row.getAttribute('title')).toBe(LOCKED);
		expect(onnewchat).not.toHaveBeenCalled();
		expect(onlogout).not.toHaveBeenCalled();
	});

	it('disables "Logi sisse" and "Loo konto" when logged out', async () => {
		const s = await setup({ user: null, locked: true }).screen;
		expect(s.getByRole('link').elements()).toHaveLength(0);
		expect(s.getByText('Logi sisse', { exact: true }).element().getAttribute('aria-disabled')).toBe(
			'true'
		);
		expect(s.getByText('Loo konto', { exact: true }).element().getAttribute('aria-disabled')).toBe(
			'true'
		);
	});

	it('all come back when the lock ends', async () => {
		const { screen } = setup({ locked: true });
		const s = await screen;
		await s.rerender({ locked: false });
		await expect.element(s.getByRole('button', { name: 'Logi välja' })).toBeEnabled();
		await expect
			.element(s.getByRole('link', { name: 'Mis on boniteet?' }))
			.toHaveAttribute('href', '/c/b');
	});
});
