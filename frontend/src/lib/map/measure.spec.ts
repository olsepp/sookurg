import { describe, expect, it } from 'vitest';
import { distanceMeters, formatDistance } from './measure';

describe('distanceMeters', () => {
	it('measures on the ground, not on the Web Mercator view', () => {
		// 0.01° of latitude is about 1112 m anywhere; on the view it would look ~1.9 times longer.
		expect(distanceMeters([26, 58], [26, 58.01])).toBeCloseTo(1112, 0);
		// 0.01° of longitude shrinks with the latitude: cos(58°) × 1112 m.
		expect(distanceMeters([26, 58], [26.01, 58])).toBeCloseTo(589, 0);
	});

	it('is zero for the same point', () => {
		expect(distanceMeters([24.7, 59.4], [24.7, 59.4])).toBe(0);
	});
});

describe('formatDistance', () => {
	it('shows whole metres', () => {
		expect(formatDistance(0, 'm')).toBe('0 m');
		expect(formatDistance(87.4, 'm')).toBe('87 m');
		expect(formatDistance(1234.5, 'm')).toBe('1235 m');
		// Estonian groups thousands from five digits up, with a no-break space.
		expect(formatDistance(12345, 'm')).toBe('12 345 m');
	});

	it('shows kilometres with two decimals and a decimal comma', () => {
		expect(formatDistance(1234.5, 'km')).toBe('1,23 km');
		expect(formatDistance(50, 'km')).toBe('0,05 km');
		expect(formatDistance(160000, 'km')).toBe('160,00 km');
	});
});
