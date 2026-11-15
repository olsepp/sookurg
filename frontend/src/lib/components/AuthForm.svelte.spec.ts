import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { ApiError } from '#lib/http.js';
import AuthForm from './AuthForm.svelte';

describe('register form', () => {
	it('shows the password rule without sending anything', async () => {
		const onsubmit = vi.fn(async () => {});
		const screen = await render(AuthForm, { props: { mode: 'register', onsubmit } });

		await screen.getByLabelText('E-post').fill('oliver@example.ee');
		await screen.getByLabelText('Parool').fill('lühike');
		await screen.getByRole('button', { name: 'Loo konto' }).click();

		await expect
			.element(screen.getByRole('alert'))
			.toHaveTextContent('Parool peab olema 8–128 märki pikk.');
		expect(onsubmit).not.toHaveBeenCalled();
	});

	it('requires an email', async () => {
		const onsubmit = vi.fn(async () => {});
		const screen = await render(AuthForm, { props: { mode: 'register', onsubmit } });

		await screen.getByLabelText('Parool').fill('salasõna123');
		await screen.getByRole('button', { name: 'Loo konto' }).click();

		await expect.element(screen.getByRole('alert')).toHaveTextContent('Sisesta e-posti aadress.');
		expect(onsubmit).not.toHaveBeenCalled();
	});

	it("shows the server's error, and disables the button while sending", async () => {
		let reject: (error: Error) => void = () => {};
		const onsubmit = vi.fn(() => new Promise<void>((_, fail) => (reject = fail)));
		const screen = await render(AuthForm, { props: { mode: 'register', onsubmit } });
		const button = screen.getByRole('button', { name: 'Loo konto' });

		await screen.getByLabelText('E-post').fill('  oliver@example.ee ');
		await screen.getByLabelText('Parool').fill('salasõna123');
		await button.click();
		await expect.element(button).toBeDisabled();
		expect(onsubmit).toHaveBeenCalledWith('oliver@example.ee', 'salasõna123');

		reject(new ApiError('Selle e-postiga konto on juba olemas.', 409));
		await expect
			.element(screen.getByRole('alert'))
			.toHaveTextContent('Selle e-postiga konto on juba olemas.');
		await expect.element(button).toBeEnabled();
	});

	it('uses the new-password autocomplete', async () => {
		const screen = await render(AuthForm, {
			props: { mode: 'register', onsubmit: async () => {} }
		});
		await expect
			.element(screen.getByLabelText('Parool'))
			.toHaveAttribute('autocomplete', 'new-password');
		await expect.element(screen.getByRole('heading', { name: 'Loo konto' })).toBeVisible();
	});
});

describe('login form', () => {
	it('uses current-password and needs a password, but no length rule', async () => {
		const onsubmit = vi.fn(async () => {});
		const screen = await render(AuthForm, { props: { mode: 'login', onsubmit } });

		await expect
			.element(screen.getByLabelText('Parool'))
			.toHaveAttribute('autocomplete', 'current-password');
		await screen.getByLabelText('E-post').fill('oliver@example.ee');
		await screen.getByRole('button', { name: 'Logi sisse' }).click();
		await expect.element(screen.getByRole('alert')).toHaveTextContent('Sisesta parool.');

		await screen.getByLabelText('Parool').fill('x');
		await screen.getByRole('button', { name: 'Logi sisse' }).click();
		expect(onsubmit).toHaveBeenCalledWith('oliver@example.ee', 'x');
	});
});
