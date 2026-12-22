import basicSsl from '@vitejs/plugin-basic-ssl';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vitest/config';
import { playwright } from '@vitest/browser-playwright';
import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';

// Where the FastAPI backend runs. The dev server forwards /api there, so the browser only
// talks to one origin (no CORS). Development only: in production Caddy does the same
// (Caddyfile).
const backendUrl = process.env.BACKEND_URL ?? 'http://localhost:8000';

// DEV_HTTPS=1 serves the dev server over HTTPS with a self-signed certificate on every network
// interface, so a phone in the same network can open https://<LAN address>:5173: geolocation
// needs a secure context, and localhost on the phone is the phone.
const devHttps = process.env.DEV_HTTPS === '1';

export default defineConfig({
	server: {
		host: devHttps ? true : undefined,
		proxy: {
			'/api': {
				target: backendUrl,
				// Send X-Forwarded-Proto (and -For), so the backend sees the browser's scheme: its
				// check_origin compares the Origin header with its own scheme and Host (the proxy
				// keeps the browser's Host; never add changeOrigin).
				xfwd: true,
				configure(proxy) {
					// When the browser aborts a streaming request (the stop button), close the
					// upstream request too, so the backend stops generating instead of finishing.
					proxy.on('proxyReq', (proxyReq, _req, res) => {
						res.on('close', () => {
							if (!res.writableEnded) proxyReq.destroy();
						});
					});
				}
			}
		}
	},
	plugins: [
		devHttps && basicSsl(),
		tailwindcss(),
		sveltekit({
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},

			// A single-page app (SSR is off): `npm run build` writes static files to build/, and
			// Caddy serves them in production (Dockerfile, Caddyfile), with index.html for every
			// path that isn't a file. Nothing is prerendered, so index.html is free for that.
			adapter: adapter({ fallback: 'index.html' })
		})
	],
	test: {
		expect: { requireAssertions: true },
		projects: [
			{
				extends: './vite.config.ts',
				test: {
					name: 'client',
					browser: {
						enabled: true,
						provider: playwright(),
						instances: [{ browser: 'chromium', headless: true }]
					},
					include: ['src/**/*.svelte.{test,spec}.{js,ts}'],
					exclude: ['src/lib/server/**']
				}
			},

			{
				extends: './vite.config.ts',
				test: {
					name: 'server',
					environment: 'node',
					include: ['src/**/*.{test,spec}.{js,ts}'],
					exclude: ['src/**/*.svelte.{test,spec}.{js,ts}']
				}
			}
		]
	}
});
