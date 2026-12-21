import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import ChatInput from './ChatInput.svelte';

describe('ChatInput while locked (spec 15 §7.4)', () => {
	it('disables the box and "Saada", with the reason; they come back after', async () => {
		const onsend = vi.fn();
		const screen = await render(ChatInput, {
			props: { streaming: false, locked: true, onsend, onstop: () => {} }
		});
		const box = screen.getByRole('textbox', { name: 'Sinu küsimus' });
		await expect.element(box).toBeDisabled();
		await expect
			.element(box)
			.toHaveAttribute('placeholder', 'Rada salvestub. Lõpeta rada, et küsida.');
		const send = screen.getByRole('button', { name: 'Saada' });
		await expect.element(send).toBeDisabled();
		await expect.element(send).toHaveAttribute('title', 'Rada salvestub. Lõpeta rada enne.');

		await screen.rerender({ locked: false });
		await expect.element(box).toBeEnabled();
		await expect.element(box).toHaveAttribute('placeholder', 'Küsi metsa kohta…');
		await box.fill('Mis on boniteet?');
		await send.click();
		expect(onsend).toHaveBeenCalledWith('Mis on boniteet?');
	});
});
