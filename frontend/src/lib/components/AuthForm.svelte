<script lang="ts">
	import type { Snippet } from 'svelte';
	import { errorMessage } from '#lib/http.js';
	import Crane from './Crane.svelte';

	interface Props {
		mode: 'login' | 'register';
		/** Log in or register. Throws an `ApiError` whose message is shown under the form. */
		onsubmit: (email: string, password: string) => Promise<void>;
		/** Links under the card: the other page, back to the chat. */
		footer?: Snippet;
	}

	let { mode, onsubmit, footer }: Props = $props();

	/** Must match the backend's password rules. */
	const PASSWORD_MIN = 8;
	const PASSWORD_MAX = 128;

	let email = $state('');
	let password = $state('');
	let error = $state<string | null>(null);
	let sending = $state(false);

	const title = $derived(mode === 'login' ? 'Logi sisse' : 'Loo konto');

	/** The checks that need no server; null if the form may be sent. */
	function check(): string | null {
		if (!email.trim()) return 'Sisesta e-posti aadress.';
		if (mode === 'register') {
			if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) {
				return `Parool peab olema ${PASSWORD_MIN}–${PASSWORD_MAX} märki pikk.`;
			}
		} else if (!password) return 'Sisesta parool.';
		return null;
	}

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (sending) return;
		error = check();
		if (error) return;

		sending = true;
		try {
			await onsubmit(email.trim(), password);
		} catch (e) {
			error = errorMessage(e);
		} finally {
			sending = false;
		}
	}
</script>

<main class="grid min-h-dvh place-items-center bg-stone-50 px-4 py-10">
	<div class="w-full max-w-sm">
		<div
			class="overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-[0_1px_2px_rgb(28_25_23/0.06),0_8px_24px_-8px_rgb(28_25_23/0.12)]"
		>
			<div class="flex items-center gap-3 border-b border-spruce-950 bg-spruce-900 px-6 py-4">
				<span class="grid size-9 shrink-0 place-items-center rounded-lg bg-lichen-200">
					<Crane part="head" cell={4} />
				</span>
				<div class="min-w-0">
					<p class="text-xs font-medium tracking-wide text-lichen-200">Sookurg</p>
					<h1 class="text-xl leading-tight font-semibold tracking-tight text-white">{title}</h1>
				</div>
			</div>

			<form onsubmit={submit} novalidate class="flex flex-col gap-4 px-6 py-6">
				<div class="flex flex-col gap-1.5">
					<label for="auth-email" class="text-sm font-medium text-stone-700">E-post</label>
					<input
						id="auth-email"
						type="email"
						autocomplete="email"
						required
						bind:value={email}
						aria-invalid={error !== null && !email.trim()}
						aria-describedby={error ? 'auth-error' : undefined}
						class="rounded-xl border-stone-300 text-stone-900 focus:border-emerald-700 focus:ring-emerald-700"
					/>
				</div>
				<div class="flex flex-col gap-1.5">
					<label for="auth-password" class="text-sm font-medium text-stone-700">Parool</label>
					<input
						id="auth-password"
						type="password"
						autocomplete={mode === 'login' ? 'current-password' : 'new-password'}
						required
						maxlength={PASSWORD_MAX}
						bind:value={password}
						aria-describedby={[
							mode === 'register' ? 'auth-password-hint' : '',
							error ? 'auth-error' : ''
						]
							.filter(Boolean)
							.join(' ') || undefined}
						class="rounded-xl border-stone-300 text-stone-900 focus:border-emerald-700 focus:ring-emerald-700"
					/>
					{#if mode === 'register'}
						<p id="auth-password-hint" class="text-xs text-stone-500">
							Vähemalt {PASSWORD_MIN} märki.
						</p>
					{/if}
				</div>

				{#if error}
					<p
						id="auth-error"
						role="alert"
						class="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800"
					>
						{error}
					</p>
				{/if}

				<button
					type="submit"
					disabled={sending}
					class="mt-1 rounded-full bg-spruce-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-spruce-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 disabled:cursor-wait disabled:opacity-70"
				>
					{title}
				</button>
			</form>
		</div>

		{#if footer}
			<div class="mt-5 flex flex-col items-center gap-2 text-sm text-stone-600">
				{@render footer()}
			</div>
		{/if}
	</div>
</main>
