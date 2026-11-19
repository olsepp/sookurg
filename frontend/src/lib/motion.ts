/**
 * Short transitions for parts of panels that come and go. None when the user asks for less
 * motion.
 */
import { cubicOut } from 'svelte/easing';
import { prefersReducedMotion } from 'svelte/motion';
import { fade, scale, slide, type TransitionConfig } from 'svelte/transition';

/** A section opening or closing: its height grows or shrinks. */
export function smoothSlide(node: Element): TransitionConfig {
	return slide(node, { duration: prefersReducedMotion.current ? 0 : 180, easing: cubicOut });
}

/** A short text or icon appearing. */
export function smoothFade(node: Element): TransitionConfig {
	return fade(node, { duration: prefersReducedMotion.current ? 0 : 150 });
}

/** A popup above a point: it grows a little out of the point below it. */
export function pop(node: HTMLElement): TransitionConfig {
	if (prefersReducedMotion.current) return { duration: 0 };
	node.style.transformOrigin = 'bottom center';
	return scale(node, { start: 0.95, duration: 160, easing: cubicOut });
}
