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
		locked
	};
}

describe('ChatHeader while locked (spec 15 §7.4)', () => {
	it('disables the sidebar toggle and "Uus vestlus", with the reason', async () => {
		const screen = await render(ChatHeader, { props: props(true) });
		for (const name of ['Näita vestlusi', 'Uus vestlus']) {
			const button = screen.getByRole('button', { name });
			await expect.element(button).toBeDisabled();
			await expect.element(button).toHaveAttribute('title', LOCKED);
		}

		await screen.rerender({ locked: false });
		await expect.element(screen.getByRole('button', { name: 'Uus vestlus' })).toBeEnabled();
	});
});
