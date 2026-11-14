<script lang="ts" module>
	/**
	 * Sookurg, the common crane (Grus grus), in pixels: 20 × 22 cells, facing right.
	 *
	 * One letter per cell: R red crown, K black face, throat and front of the neck, E eye,
	 * W the white stripe from behind the eye down the neck, B beak, b beak tip, H light grey
	 * back, G grey body, S shaded grey (belly, folded wing), D dark drooping tail "bustle",
	 * d its darkest feather tips, L legs; "." is empty.
	 *
	 * The body and legs never move. The neck and head are drawn in several poses; one is
	 * shown at a time, switched by CSS keyframes in whole frames (no smooth movement).
	 */
	const BODY = [
		'....................',
		'....................',
		'....................',
		'....................',
		'....................',
		'....................',
		'....................',
		'....................',
		'....................',
		'....................',
		'......HHHHHHGG......',
		'...DDHHHHGGGGGG.....',
		'..DDDDGGGGGGGGG.....',
		'.DDdDDDGGGSSGGS.....',
		'.DdDDdDSSSSSSS......',
		'.d.DdD.D.SSS........',
		'...d..d..L.L........',
		'.........L.L........',
		'.........L.L........',
		'.........L.L........',
		'.........L.L........',
		'........LL.LLL......'
	];

	/** Standing tall, the neck in a gentle S. The resting pose. */
	const STAND = [
		'............RR......',
		'...........WKKK.....',
		'...........WWKEBBb..',
		'...........WWKK.....',
		'...........WKK......',
		'...........WK.......',
		'...........WK.......',
		'...........GK.......',
		'............GG......',
		'............GGG.....'
	];

	/** Beak tipped up: looking around (idle), between pecks (working). */
	const LOOK = [
		'............RR...b..',
		'...........WKKKBB...',
		'...........WWKE.....',
		'...........WWKK.....',
		'...........WKK......',
		'...........WK.......',
		'...........WK.......',
		'...........GK.......',
		'............GG......',
		'............GGG.....'
	];

	/** Head thrown back, beak to the sky: the crane's call, when an answer is done. */
	const CALL = [
		'..............b.....',
		'...........RR.B.....',
		'...........KKEB.....',
		'...........WKK......',
		'...........WKK......',
		'...........WK.......',
		'...........WK.......',
		'...........GK.......',
		'............GG......',
		'............GGG.....'
	];

	/** Neck stretched forward, scanning the ground. */
	const REACH = [
		'....................',
		'....................',
		'....................',
		'....................',
		'....................',
		'...............RR...',
		'..............WKKEK.',
		'..............WWKKBB',
		'.............WKK...b',
		'............GGK.....'
	];

	/**
	 * Beak down at the ground: foraging. The neck arcs forward and down, so its white back
	 * and the red crown face outwards.
	 */
	const PECK = [
		'....................',
		'....................',
		'....................',
		'....................',
		'....................',
		'....................',
		'....................',
		'....................',
		'....................',
		'.............GG.....',
		'..............GG....',
		'...............KW...',
		'...............KW...',
		'................KW..',
		'................KW..',
		'................KKR.',
		'................KEK.',
		'.................KK.',
		'.................B..',
		'.................B..',
		'.................b..'
	];

	const COLORS: Record<string, string> = {
		R: '#c8312e',
		K: '#1f2121',
		E: '#e8a33d',
		W: '#f2f1ea',
		B: '#9c9a82',
		b: '#6f6e5c',
		H: '#c4cacd',
		G: '#a2a9ae',
		S: '#7f878c',
		D: '#535a5f',
		d: '#3a3f42',
		L: '#2f332f'
	};

	interface Pixel {
		key: string;
		x: number;
		y: number;
		color: string;
		eye: boolean;
	}

	function pixels(rows: string[]): Pixel[] {
		return rows.flatMap((row, y) =>
			[...row].flatMap((cell, x) =>
				cell === '.' ? [] : [{ key: `${x},${y}`, x, y, color: COLORS[cell], eye: cell === 'E' }]
			)
		);
	}

	const BODY_PIXELS = pixels(BODY);
	/** Every pose but the resting one is only drawn for the full crane. */
	const POSES = [
		{ name: 'look', pixels: pixels(LOOK) },
		{ name: 'call', pixels: pixels(CALL) },
		{ name: 'reach', pixels: pixels(REACH) },
		{ name: 'peck', pixels: pixels(PECK) }
	];
	const STAND_PIXELS = pixels(STAND);
</script>

<script lang="ts">
	interface Props {
		/** Forage (reach, peck, look up) while an answer is being prepared. */
		working?: boolean;
		/** `full`: the standing crane; `head`: just the head, for the logo. */
		part?: 'full' | 'head';
		/** Size of one pixel cell, in CSS pixels. */
		cell?: number;
		class?: string;
	}

	let { working = false, part = 'full', cell = 2, class: className = '' }: Props = $props();

	// The head crop: columns 12–17 and rows 0–4 (crown, face, eye, beak), half a cell of
	// margin above and below. The white neck stripe is left out: it vanishes on the lichen tile.
	const box = $derived(
		part === 'head' ? { x: 12, y: -0.5, w: 6, h: 5 } : { x: 0, y: 0, w: 20, h: 22 }
	);

	/** True for a moment after an answer is done: the crane calls once. */
	let calling = $state(false);
	let wasWorking = false;
	$effect(() => {
		const now = working;
		const finished = wasWorking && !now;
		wasWorking = now;
		if (!finished) return;
		calling = true;
		const timer = setTimeout(() => (calling = false), 1400);
		return () => {
			clearTimeout(timer);
			calling = false;
		};
	});
</script>

<svg
	viewBox="{box.x} {box.y} {box.w} {box.h}"
	width={box.w * cell}
	height={box.h * cell}
	shape-rendering="crispEdges"
	class="crane {className}"
	class:working
	class:calling={calling && !working}
	aria-hidden="true"
>
	{#if part === 'full'}
		{#each BODY_PIXELS as p (p.key)}
			<rect x={p.x} y={p.y} width="1" height="1" fill={p.color} />
		{/each}
		{#each POSES as pose (pose.name)}
			<g class="pose pose-{pose.name}">
				{#each pose.pixels as p (p.key)}
					<rect x={p.x} y={p.y} width="1" height="1" fill={p.color} />
				{/each}
			</g>
		{/each}
	{/if}
	<g class="pose pose-stand">
		{#each STAND_PIXELS as p (p.key)}
			<rect x={p.x} y={p.y} width="1" height="1" fill={p.color} class:eye={p.eye} />
		{/each}
	</g>
</svg>

<style>
	/*
	 * One pose at a time. All timing uses steps(1, end): each keyframe holds until the next,
	 * so poses switch like frames of a sprite.
	 */
	.pose {
		opacity: 0;
		animation-timing-function: steps(1, end);
		animation-iteration-count: infinite;
	}
	.pose-stand {
		opacity: 1;
	}

	/* Idle: stands still, blinks now and then, and every 9 s looks up for a moment. */
	.eye {
		animation: blink 5s steps(1, end) infinite;
	}
	.pose-stand {
		animation-name: idle-stand;
		animation-duration: 9s;
	}
	.pose-look {
		animation-name: idle-look;
		animation-duration: 9s;
	}

	/* Working: reach, peck, peck, look up; then again. Busy, not frantic. */
	.working .pose-stand {
		animation-name: work-stand;
		animation-duration: 2.4s;
	}
	.working .pose-reach {
		animation-name: work-reach;
		animation-duration: 2.4s;
	}
	.working .pose-peck {
		animation-name: work-peck;
		animation-duration: 2.4s;
	}
	.working .pose-look {
		animation-name: work-look;
		animation-duration: 2.4s;
	}

	/* Done: one call, beak to the sky, twice. */
	.calling .pose-stand {
		animation: call-stand 1.4s steps(1, end) 1;
	}
	.calling .pose-call {
		animation: call-call 1.4s steps(1, end) 1;
	}
	.calling .pose-look {
		animation: none;
	}

	@keyframes blink {
		0%,
		94% {
			fill: #e8a33d;
		}
		95%,
		100% {
			fill: #1f2121;
		}
	}

	@keyframes idle-stand {
		0% {
			opacity: 1;
		}
		62% {
			opacity: 0;
		}
		72% {
			opacity: 1;
		}
	}
	@keyframes idle-look {
		0% {
			opacity: 0;
		}
		62% {
			opacity: 1;
		}
		72% {
			opacity: 0;
		}
	}

	@keyframes work-stand {
		0% {
			opacity: 1;
		}
		14% {
			opacity: 0;
		}
		68% {
			opacity: 1;
		}
		86% {
			opacity: 0;
		}
	}
	@keyframes work-reach {
		0% {
			opacity: 0;
		}
		14% {
			opacity: 1;
		}
		26% {
			opacity: 0;
		}
		38% {
			opacity: 1;
		}
		44% {
			opacity: 0;
		}
		56% {
			opacity: 1;
		}
		68% {
			opacity: 0;
		}
	}
	@keyframes work-peck {
		0% {
			opacity: 0;
		}
		26% {
			opacity: 1;
		}
		38% {
			opacity: 0;
		}
		44% {
			opacity: 1;
		}
		56% {
			opacity: 0;
		}
	}
	@keyframes work-look {
		0% {
			opacity: 0;
		}
		86% {
			opacity: 1;
		}
	}

	@keyframes call-stand {
		0% {
			opacity: 0;
		}
		30% {
			opacity: 1;
		}
		45% {
			opacity: 0;
		}
		75% {
			opacity: 1;
		}
	}
	@keyframes call-call {
		0% {
			opacity: 1;
		}
		30% {
			opacity: 0;
		}
		45% {
			opacity: 1;
		}
		75% {
			opacity: 0;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.pose,
		.eye {
			animation: none !important;
		}
	}
</style>
