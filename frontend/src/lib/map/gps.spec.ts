import { describe, expect, it, vi } from 'vitest';
import { GpsTracker, WATCH_OPTIONS } from './gps.svelte';
import type { ScreenLock, ScreenLockKind } from './wake';

/** A fake `navigator.geolocation`: the test pushes fixes and errors to the open watches. */
function fakeGeolocation() {
	const watches = new Map<
		number,
		{ success: PositionCallback; error: PositionErrorCallback | null | undefined }
	>();
	let nextId = 1;
	const geolocation = {
		watchPosition: vi.fn<Geolocation['watchPosition']>((success, error) => {
			const id = nextId++;
			watches.set(id, { success, error });
			return id;
		}),
		clearWatch: vi.fn((id: number) => {
			watches.delete(id);
		})
	};
	return {
		geolocation,
		watches,
		position(lon: number, lat: number, accuracy: number) {
			for (const { success } of watches.values()) {
				success({ coords: { longitude: lon, latitude: lat, accuracy } } as GeolocationPosition);
			}
		},
		error(code: 1 | 2 | 3) {
			for (const { error } of watches.values()) {
				error?.({ code, message: '' } as GeolocationPositionError);
			}
		}
	};
}

/** A fake screen lock that records acquire / release and reports its kind. */
function fakeLock(kind: ScreenLockKind = 'native') {
	const lock: ScreenLock & { kind: ScreenLockKind } = {
		kind: 'none',
		onchange: null,
		acquire: vi.fn(async () => {
			lock.kind = kind;
			lock.onchange?.(kind);
			return kind !== 'none';
		}),
		release: vi.fn(() => {
			lock.kind = 'none';
			lock.onchange?.('none');
		})
	};
	return lock;
}

function make(options: { secure?: boolean; geolocation?: null } = {}) {
	const geo = fakeGeolocation();
	const lock = fakeLock();
	let now = 1000;
	const tracker = new GpsTracker({
		geolocation: options.geolocation === null ? null : geo.geolocation,
		secure: options.secure ?? true,
		screenLock: lock,
		now: () => now
	});
	return {
		tracker,
		lock,
		...geo,
		setNow(value: number) {
			now = value;
		}
	};
}

describe('GpsTracker reasons', () => {
	it('watches while one reason wants it', () => {
		const { tracker, geolocation, watches } = make();
		expect(tracker.status).toBe('off');
		tracker.want('lookup', true);
		expect(geolocation.watchPosition).toHaveBeenCalledOnce();
		expect(geolocation.watchPosition.mock.calls[0][2]).toEqual(WATCH_OPTIONS);
		expect(watches.size).toBe(1);
		expect(tracker.status).toBe('starting');
		expect(tracker.wants('lookup')).toBe(true);
	});

	it('keeps one watch for two reasons, until both are off', () => {
		const { tracker, geolocation, watches } = make();
		tracker.want('lookup', true);
		tracker.want('map', true);
		expect(geolocation.watchPosition).toHaveBeenCalledOnce();
		tracker.want('lookup', false);
		expect(watches.size).toBe(1);
		expect(geolocation.clearWatch).not.toHaveBeenCalled();
		tracker.want('map', false);
		expect(geolocation.clearWatch).toHaveBeenCalledOnce();
		expect(watches.size).toBe(0);
		expect(tracker.status).toBe('off');
	});

	it('forgets the fix when the watch stops', () => {
		const { tracker, position } = make();
		tracker.want('map', true);
		position(26.7, 58.38, 8);
		expect(tracker.fix).not.toBeNull();
		tracker.want('map', false);
		expect(tracker.fix).toBeNull();
	});

	it('stop() turns every reason off', () => {
		const { tracker, watches, lock } = make();
		tracker.want('map', true);
		tracker.want('measure', true);
		tracker.want('lookup', true);
		tracker.stop();
		expect(watches.size).toBe(0);
		expect(tracker.active).toBe(false);
		expect(lock.release).toHaveBeenCalledOnce();
	});

	it('mapClosed() lets go of the dot and GPS mode; mapOpened() brings the dot back', () => {
		const { tracker, watches, lock } = make();
		tracker.want('map', true);
		tracker.want('measure', true);
		tracker.mapClosed();
		expect(tracker.active).toBe(false);
		expect(watches.size).toBe(0);
		expect(lock.release).toHaveBeenCalledOnce();
		tracker.mapOpened();
		expect(tracker.wants('map')).toBe(true);
		expect(tracker.wants('measure')).toBe(false);
		// Once only: closed with the dot off, it stays off.
		tracker.want('map', false);
		tracker.mapClosed();
		tracker.mapOpened();
		expect(tracker.wants('map')).toBe(false);
	});

	it('mapClosed() keeps a lookup going', () => {
		const { tracker, watches } = make();
		tracker.want('lookup', true);
		tracker.want('map', true);
		tracker.mapClosed();
		expect(tracker.wants('lookup')).toBe(true);
		expect(watches.size).toBe(1);
	});

	it('ignores a fix arriving after the watch stopped', () => {
		const { tracker, watches } = make();
		tracker.want('map', true);
		const [watch] = watches.values();
		tracker.want('map', false);
		watch.success({ coords: { longitude: 1, latitude: 2, accuracy: 3 } } as GeolocationPosition);
		expect(tracker.fix).toBeNull();
		expect(tracker.status).toBe('off');
	});
});

describe('GpsTracker fixes and status', () => {
	it('takes the fix with the time it arrived', () => {
		const { tracker, position, setNow } = make();
		tracker.want('map', true);
		setNow(5000);
		position(26.7, 58.38, 8);
		expect(tracker.status).toBe('on');
		expect(tracker.fix).toEqual({ point: [26.7, 58.38], accuracy: 8, time: 5000 });
		setNow(6000);
		position(26.71, 58.39, 4);
		expect(tracker.fix).toEqual({ point: [26.71, 58.39], accuracy: 4, time: 6000 });
	});

	it('is insecure outside a secure context, and never watches', () => {
		const { tracker, geolocation, lock } = make({ secure: false });
		expect(tracker.status).toBe('insecure');
		tracker.want('map', true);
		expect(geolocation.watchPosition).not.toHaveBeenCalled();
		expect(lock.acquire).not.toHaveBeenCalled();
		expect(tracker.status).toBe('insecure');
	});

	it('is unavailable without the geolocation API', () => {
		const { tracker } = make({ geolocation: null });
		expect(tracker.supported).toBe(false);
		expect(tracker.status).toBe('unavailable');
		tracker.want('lookup', true);
		expect(tracker.status).toBe('unavailable');
	});

	it('is denied when the user refuses, and stops watching', () => {
		const { tracker, error, watches } = make();
		tracker.want('lookup', true);
		error(1);
		expect(tracker.status).toBe('denied');
		expect(watches.size).toBe(0);
	});

	it('stays denied when another reason goes off, and asks again when one comes on', () => {
		const { tracker, error, geolocation } = make();
		tracker.want('lookup', true);
		tracker.want('map', true);
		error(1);
		tracker.want('lookup', false);
		expect(tracker.status).toBe('denied');
		expect(geolocation.watchPosition).toHaveBeenCalledOnce();
		tracker.want('measure', true);
		expect(geolocation.watchPosition).toHaveBeenCalledTimes(2);
		expect(tracker.status).toBe('starting');
	});

	it('is off again once no reason wants it after a refusal', () => {
		const { tracker, error } = make();
		tracker.want('lookup', true);
		error(1);
		tracker.want('lookup', false);
		expect(tracker.status).toBe('off');
	});

	it('is unavailable when the position is, and keeps watching', () => {
		const { tracker, error, watches } = make();
		tracker.want('map', true);
		error(2);
		expect(tracker.status).toBe('unavailable');
		expect(watches.size).toBe(1);
	});

	it('is unavailable after a timeout, then on with the next fix', () => {
		const { tracker, error, position, watches } = make();
		tracker.want('map', true);
		position(26.7, 58.38, 8);
		error(3);
		expect(tracker.status).toBe('unavailable');
		expect(watches.size).toBe(1);
		// The last fix stays; its age tells whether it can still be used.
		expect(tracker.fix).not.toBeNull();
		position(26.7, 58.38, 6);
		expect(tracker.status).toBe('on');
	});
});

describe('GpsTracker screen lock', () => {
	it('holds it for the map and for measuring', () => {
		const { tracker, lock } = make();
		tracker.want('map', true);
		expect(lock.acquire).toHaveBeenCalledOnce();
		expect(tracker.screenLock).toBe('native');
		tracker.want('measure', true);
		expect(lock.acquire).toHaveBeenCalledOnce();
		tracker.want('map', false);
		expect(lock.release).not.toHaveBeenCalled();
		tracker.want('measure', false);
		expect(lock.release).toHaveBeenCalledOnce();
		expect(tracker.screenLock).toBe('none');
	});

	it('asks for it in the same call as want(), for the tap', () => {
		const { tracker, lock } = make();
		tracker.want('measure', true);
		expect(lock.acquire).toHaveBeenCalledOnce();
	});

	it('does not hold it for a lookup alone', () => {
		const { tracker, lock } = make();
		tracker.want('lookup', true);
		expect(lock.acquire).not.toHaveBeenCalled();
		tracker.want('map', true);
		expect(lock.acquire).toHaveBeenCalledOnce();
		tracker.want('map', false);
		expect(lock.release).toHaveBeenCalledOnce();
		// The lookup still watches.
		expect(tracker.active).toBe(true);
	});
});
