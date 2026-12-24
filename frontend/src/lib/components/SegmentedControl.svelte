<script lang="ts" generics="T extends string">
	import type { Snippet } from 'svelte';

	interface Option {
		id: T;
		/** The button text, or its name when `icon` draws the button. */
		label: string;
		/** Tooltip. */
		title?: string;
		/** The button opens a menu (a menu button): `aria-haspopup="menu"`. */
		popup?: boolean;
	}

	interface Props {
		options: readonly Option[];
		value: T;
		onselect: (id: T) => void;
		/** The group's name, e.g. "Aluskaart". */
		label: string;
		/** `sm`/`md`: text segments; `touch`: `sm` for a thumb (40 px high); `icon`: square icon buttons on a floating bar; `touch-icon`: those for a thumb (44 px). */
		size?: 'sm' | 'md' | 'touch' | 'icon' | 'touch-icon';
		/** Draws an option's button instead of its label. */
		icon?: Snippet<[T]>;
		/** The `popup` option whose menu is open (its `aria-expanded`); none by default. */
		expanded?: T | null;
	}

	let { options, value, onselect, label, size = 'md', icon, expanded = null }: Props = $props();

	const index = $derived(options.findIndex((option) => option.id === value));

	/** Per size: the group, the sliding indicator, a button; `pad` is the group's padding. */
	const SIZES = {
		sm: {
			pad: '2px',
			group: 'rounded-md bg-white ring-1 ring-stone-300 ring-inset',
			indicator: 'rounded',
			button: 'rounded px-2 py-0.5 text-xs'
		},
		md: {
			pad: '3px',
			group: 'rounded-lg bg-stone-100 ring-1 ring-stone-200 ring-inset',
			indicator: 'rounded-md',
			button: 'rounded-md px-3 py-1 text-sm'
		},
		touch: {
			pad: '2px',
			group: 'rounded-lg bg-white ring-1 ring-stone-300 ring-inset',
			indicator: 'rounded-md',
			button: 'min-h-10 min-w-11 rounded-md px-3 text-sm'
		},
		icon: {
			pad: '4px',
			group:
				'rounded-xl bg-white/90 shadow-lg shadow-stone-900/10 ring-1 ring-stone-900/10 backdrop-blur-sm',
			indicator: 'rounded-lg',
			button: 'grid size-9 place-items-center rounded-lg'
		},
		'touch-icon': {
			pad: '4px',
			group:
				'rounded-xl bg-white/90 shadow-lg shadow-stone-900/10 ring-1 ring-stone-900/10 backdrop-blur-sm',
			indicator: 'rounded-lg',
			button: 'grid size-11 place-items-center rounded-lg'
		}
	} as const;

	const style = $derived(SIZES[size]);
</script>

<!-- Equal segments; one green block slides to the chosen one. -->
<div
	role="group"
	aria-label={label}
	class={['segmented relative grid auto-cols-fr grid-flow-col', style.group]}
	style:--pad={style.pad}
	style:--count={options.length}
	style:--index={Math.max(index, 0)}
>
	{#if index >= 0}
		<span
			class={[
				'indicator absolute bg-emerald-800 shadow-sm shadow-emerald-950/30 transition-transform duration-250 ease-out motion-reduce:transition-none',
				style.indicator
			]}
			aria-hidden="true"
		></span>
	{/if}
	{#each options as option (option.id)}
		<button
			type="button"
			onclick={() => onselect(option.id)}
			aria-pressed={option.id === value}
			aria-haspopup={option.popup ? 'menu' : undefined}
			aria-expanded={option.popup ? option.id === expanded : undefined}
			aria-label={icon ? option.label : undefined}
			title={option.title}
			class={[
				'relative font-medium whitespace-nowrap text-stone-600 transition-colors duration-200 not-aria-pressed:hover:bg-stone-900/5 not-aria-pressed:hover:text-stone-900 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-emerald-700 aria-pressed:text-white',
				style.button
			]}
		>
			{#if icon}
				{@render icon(option.id)}
			{:else}
				{option.label}
			{/if}
		</button>
	{/each}
</div>

<style>
	.segmented {
		padding: var(--pad);
	}

	/* One segment wide, moved by whole segments: the buttons are equal (`auto-cols-fr`). */
	.indicator {
		top: var(--pad);
		bottom: var(--pad);
		left: var(--pad);
		width: calc((100% - 2 * var(--pad)) / var(--count));
		transform: translateX(calc(var(--index) * 100%));
	}
</style>
