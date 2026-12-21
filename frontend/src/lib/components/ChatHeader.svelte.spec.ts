import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import ChatHeader from './ChatHeader.svelte';

const LOCKED = 'Rada salvestub. Lõpeta rada enne.';

function props(locked: boolean) {
	return {
		title: 'Mis on boniteet?',
		sidebarShown: false,
		showToggle: true,
		ontogglesidebar: () => {},
		onnewchat: () => {},
		canStartNew: true,
		showNewChat: true,
		showLogin: true,
		locked
	};
}

describe('ChatHeader while locked (spec 15 §7.4)', () => {
	it('disables the sidebar toggle, "Uus vestlus" and "Logi sisse", with the reason', async () => {
		const screen = await render(ChatHeader, { props: props(true) });
		for (const name of ['Näita vestlusi', 'Uus vestlus']) {
			const button = screen.getByRole('button', { name });
			await expect.element(button).toBeDisabled();
			await expect.element(button).toHaveAttribute('title', LOCKED);
		}
		const login = screen.getByText('Logi sisse', { exact: true }).element();
		expect(login.getAttribute('href')).toBeNull();
		expect(login.getAttribute('aria-disabled')).toBe('true');

		await screen.rerender({ locked: false });
		await expect.element(screen.getByRole('button', { name: 'Uus vestlus' })).toBeEnabled();
		await expect
			.element(screen.getByRole('link', { name: 'Logi sisse' }))
			.toHaveAttribute('href', '/login');
	});
});
