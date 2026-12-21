import { describe, expect, it, vi } from 'vitest';
import { createScreenLock, type NoSleepLike, type ScreenLockDeps, type WakeSentinel } from './wake';

/** A fake `navigator.wakeLock`; `refuse` makes requests reject. */
function fakeWakeLock(refuse = false) {
	const sentinels: (WakeSentinel & { released: boolean })[] = [];
	const wakeLock = {
		request: vi.fn(async () => {
			if (refuse) throw new DOMException('Not allowed', 'NotAllowedError');
			const sentinel = {
				released: false,
				release: vi.fn(async () => {
					sentinel.released = true;
				})
			};
			sentinels.push(sentinel);
			return sentinel;
		})
	};
	return { wakeLock, sentinels };
}

/** A fake `NoSleep`; `refuse` makes `enable` reject. */
function fakeNoSleep(refuse = false) {
	const noSleep = {
		isEnabled: false as boolean,
		enable: vi.fn(async () => {
			if (refuse) throw new Error('play() failed');
			noSleep.isEnabled = true;
		}),
		disable: vi.fn(() => {
			noSleep.isEnabled = false;
		})
	} satisfies NoSleepLike;
	const loadNoSleep = vi.fn(async () => noSleep);
	return { noSleep, loadNoSleep };
}

/** A fake `document` whose visibility the test sets. */
function fakeDocument() {
	const listeners = new Set<() => void>();
	const doc = {
		visibilityState: 'visible' as DocumentVisibilityState,
		addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
		removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
		/** Sets the visibility and tells the listeners, then lets their requests settle. */
		async show(visible: boolean) {
			doc.visibilityState = visible ? 'visible' : 'hidden';
			for (const listener of [...listeners]) listener();
			await settle();
		},
		listeners
	};
	return doc;
}

async function settle() {
	for (let i = 0; i < 5; i++) await Promise.resolve();
}

function make(deps: {
	wakeLock?: ReturnType<typeof fakeWakeLock>['wakeLock'];
	refuseNoSleep?: boolean;
}) {
	const doc = fakeDocument();
	const fallback = fakeNoSleep(deps.refuseNoSleep);
	const lock = createScreenLock({
		navigator: deps.wakeLock ? { wakeLock: deps.wakeLock } : {},
		document: doc as unknown as ScreenLockDeps['document'],
		loadNoSleep: fallback.loadNoSleep
	});
	const kinds: string[] = [];
	lock.onchange = (kind) => kinds.push(kind);
	return { lock, doc, kinds, ...fallback };
}

describe('ScreenLock', () => {
	it('uses the native wake lock when it works', async () => {
		const { wakeLock } = fakeWakeLock();
		const { lock, kinds, loadNoSleep } = make({ wakeLock });
		expect(await lock.acquire()).toBe(true);
		expect(lock.kind).toBe('native');
		expect(kinds).toEqual(['native']);
		expect(wakeLock.request).toHaveBeenCalledWith('screen');
		expect(loadNoSleep).not.toHaveBeenCalled();
	});

	it('falls back to NoSleep when the API is missing', async () => {
		const { lock, noSleep } = make({});
		expect(await lock.acquire()).toBe(true);
		expect(lock.kind).toBe('fallback');
		expect(noSleep.enable).toHaveBeenCalledOnce();
	});

	it('falls back to NoSleep when the request is refused', async () => {
		const { wakeLock } = fakeWakeLock(true);
		const { lock, noSleep } = make({ wakeLock });
		expect(await lock.acquire()).toBe(true);
		expect(lock.kind).toBe('fallback');
		expect(noSleep.enable).toHaveBeenCalledOnce();
	});

	it("is 'none' when both fail", async () => {
		const { wakeLock } = fakeWakeLock(true);
		const { lock, kinds } = make({ wakeLock, refuseNoSleep: true });
		expect(await lock.acquire()).toBe(false);
		expect(lock.kind).toBe('none');
		expect(kinds).toEqual([]);
	});

	it('asks once for two acquires in a row', async () => {
		const { wakeLock } = fakeWakeLock();
		const { lock } = make({ wakeLock });
		await Promise.all([lock.acquire(), lock.acquire()]);
		await lock.acquire();
		expect(wakeLock.request).toHaveBeenCalledOnce();
	});

	it('asks again when the page is visible after being hidden', async () => {
		const { wakeLock, sentinels } = fakeWakeLock();
		const { lock, doc } = make({ wakeLock });
		await lock.acquire();
		// The browser drops the lock when the page is hidden.
		await doc.show(false);
		sentinels[0].released = true;
		expect(wakeLock.request).toHaveBeenCalledOnce();
		await doc.show(true);
		expect(wakeLock.request).toHaveBeenCalledTimes(2);
		expect(lock.kind).toBe('native');
	});

	it('does not ask again while the lock still holds', async () => {
		const { wakeLock } = fakeWakeLock();
		const { lock, doc } = make({ wakeLock });
		await lock.acquire();
		await doc.show(true);
		expect(wakeLock.request).toHaveBeenCalledOnce();
	});

	it('plays the fallback again when the page is visible', async () => {
		const { lock, doc, noSleep } = make({});
		await lock.acquire();
		await doc.show(false);
		await doc.show(true);
		expect(noSleep.enable).toHaveBeenCalledTimes(2);
		expect(lock.kind).toBe('fallback');
	});

	it('does not ask again after release()', async () => {
		const { wakeLock, sentinels } = fakeWakeLock();
		const { lock, doc } = make({ wakeLock });
		await lock.acquire();
		lock.release();
		expect(doc.listeners.size).toBe(0);
		sentinels[0].released = true;
		await doc.show(true);
		expect(wakeLock.request).toHaveBeenCalledOnce();
	});

	it('releases a native lock', async () => {
		const { wakeLock, sentinels } = fakeWakeLock();
		const { lock, kinds } = make({ wakeLock });
		await lock.acquire();
		lock.release();
		expect(sentinels[0].release).toHaveBeenCalledOnce();
		expect(lock.kind).toBe('none');
		expect(kinds).toEqual(['native', 'none']);
	});

	it('releases the fallback', async () => {
		const { lock, noSleep } = make({});
		await lock.acquire();
		lock.release();
		await settle();
		expect(noSleep.disable).toHaveBeenCalledOnce();
		expect(lock.kind).toBe('none');
	});

	it('lets go of a lock that arrives after release()', async () => {
		const { wakeLock, sentinels } = fakeWakeLock();
		const { lock } = make({ wakeLock });
		const pending = lock.acquire();
		lock.release();
		expect(await pending).toBe(false);
		expect(sentinels[0].release).toHaveBeenCalledOnce();
		expect(lock.kind).toBe('none');
	});

	it('asks afresh when acquired again while a released request is in flight', async () => {
		const { wakeLock, sentinels } = fakeWakeLock();
		const { lock } = make({ wakeLock });
		const first = lock.acquire();
		lock.release();
		const second = lock.acquire();
		expect(await first).toBe(false);
		expect(await second).toBe(true);
		expect(sentinels[0].release).toHaveBeenCalledOnce();
		expect(sentinels[1].released).toBe(false);
		expect(lock.kind).toBe('native');
	});

	it('can be acquired again after release()', async () => {
		const { wakeLock } = fakeWakeLock();
		const { lock } = make({ wakeLock });
		await lock.acquire();
		lock.release();
		expect(await lock.acquire()).toBe(true);
		expect(lock.kind).toBe('native');
		expect(wakeLock.request).toHaveBeenCalledTimes(2);
	});
});
