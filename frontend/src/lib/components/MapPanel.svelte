<script lang="ts">
	import 'ol/ol.css';
	import { isEmpty } from 'ol/extent';
	import Feature, { type FeatureLike } from 'ol/Feature';
	import GeoJSON from 'ol/format/GeoJSON';
	import Point from 'ol/geom/Point';
	import TileLayer from 'ol/layer/Tile';
	import VectorLayer from 'ol/layer/Vector';
	import OlMap from 'ol/Map';
	import Overlay from 'ol/Overlay';
	import type { Pixel } from 'ol/pixel';
	import { fromLonLat, transformExtent } from 'ol/proj';
	import VectorSource from 'ol/source/Vector';
	import XYZ from 'ol/source/XYZ';
	import { Circle, Fill, Stroke, Style, Text } from 'ol/style';
	import View from 'ol/View';
	import { tick, untrack } from 'svelte';
	import { cubicOut } from 'svelte/easing';
	import { fly, slide, type TransitionConfig } from 'svelte/transition';
	import { on } from 'svelte/events';
	import type { FeatureCollection, MapLayer, StandProperties } from '#lib/chat/types.js';
	import { fetchComposition, StandRequestError, type StandComposition } from '#lib/map/api.js';
	import {
		BASEMAP_ATTRIBUTION,
		BASEMAP_MAX_ZOOM,
		BASEMAPS,
		DEFAULT_BASEMAP,
		type BasemapId
	} from '#lib/map/basemaps.js';
	import { mapTitle, matchMarkers, type Extent, type MatchMarker } from '#lib/map/panel.js';
	import { compositionFooter, popupStoreys, standSummary } from '#lib/map/popup.js';
	import {
		darken,
		legendRows,
		speciesGroup,
		withAlpha,
		type SpeciesGroupId
	} from '#lib/map/species.js';
	import type { MapState } from '#lib/map/state.svelte.js';

	interface Props {
		map: MapState;
		onclose: () => void;
	}

	let { map, onclose }: Props = $props();

	let basemap = $state<BasemapId>(DEFAULT_BASEMAP);

	/** The legend of the stands on the map: species groups by total area. */
	const legend = $derived(map.stands ? legendRows(map.stands.features) : []);
	/** What follows "Kaart" in the header, per scope. */
	const title = $derived(mapTitle(map.kind, map.scope, map.parcel));
	/** The search matches' numbered markers, also listed in the control box. */
	const markers = $derived(matchMarkers(map.matches));

	/** Set once the map exists: zoom to a search match (its row or marker was clicked). */
	let zoomToMatch: ((marker: MatchMarker) => void) | null = null;

	/** The open stand popup: the clicked stand's properties, then its composition. */
	interface Popup {
		props: Partial<StandProperties> & { cadastral_id?: string };
		status: 'loading' | 'ready' | 'error';
		composition: StandComposition | null;
		error: string | null;
	}
	let popup = $state.raw<Popup | null>(null);
	/** Set once the map exists; the popup's overlay is attached to it. */
	let olMap = $state.raw<OlMap | null>(null);
	let popupOverlay: Overlay | null = null;
	let popupRequest: AbortController | null = null;

	/** Open the popup for a stand at `coordinate` and load its composition. */
	function openPopup(props: Popup['props'], coordinate: number[]) {
		closePopup();
		const cadastralId = map.standUnit(props.cadastral_id);
		if (!props.stand || !cadastralId) return;

		const controller = new AbortController();
		popupRequest = controller;
		popup = { props, status: 'loading', composition: null, error: null };
		popupOverlay?.setPosition(coordinate);

		fetchComposition(cadastralId, props.stand, controller.signal).then(
			async (composition) => {
				if (popupRequest !== controller || !popup) return;
				popup = { ...popup, status: 'ready', composition };
				// The popup grew: keep it inside the map.
				await tick();
				popupOverlay?.panIntoView({ animation: { duration: 200 }, margin: 16 });
			},
			(error: unknown) => {
				if (popupRequest !== controller || !popup) return;
				const message =
					error instanceof StandRequestError ? error.message : 'Koosseisu ei õnnestunud laadida.';
				popup = { ...popup, status: 'error', error: message };
			}
		);
	}

	function closePopup() {
		popupRequest?.abort();
		popupRequest = null;
		popup = null;
		popupOverlay?.setPosition(undefined);
	}

	/** Attachment: the popup element becomes an OpenLayers overlay once the map exists. */
	function attachPopup(element: HTMLElement) {
		const target = olMap;
		if (!target) return;
		const overlay = new Overlay({
			element,
			positioning: 'bottom-center',
			offset: [0, -12],
			autoPan: { animation: { duration: 200 }, margin: 16 }
		});
		target.addOverlay(overlay);
		popupOverlay = overlay;
		return () => {
			closePopup();
			target.removeOverlay(overlay);
			popupOverlay = null;
		};
	}

	const ESTONIA = [25.0, 58.6]; // lon, lat
	const LABEL_MIN_ZOOM = 14;
	const LABEL_FONT = '600 12px system-ui, sans-serif';
	/** Search matches: a blue that neither the parcels, the stands nor the highlight use. */
	const MATCH_COLOR = '#1d4ed8';
	const CHECKBOX_CLASS =
		'rounded border-stone-400 text-emerald-700 focus:ring-emerald-700 disabled:border-stone-300';

	/** An EPSG:4326 extent in the view's projection. */
	function toView(extent: Extent): number[] {
		return transformExtent(extent, 'EPSG:4326', 'EPSG:3857');
	}

	/** The backend sends EPSG:4326; the view (like the basemap tiles) is Web Mercator. */
	const geojson = new GeoJSON({ dataProjection: 'EPSG:4326', featureProjection: 'EPSG:3857' });

	function setFeatures(source: VectorSource, collection: FeatureCollection | null) {
		source.clear();
		if (collection) source.addFeatures(geojson.readFeatures(collection));
	}

	/** A style that draws the stand name. One instance per layer; the text is set per feature. */
	function standLabel(): Style {
		return new Style({
			text: new Text({
				font: LABEL_FONT,
				fill: new Fill({ color: '#1c1917' }),
				stroke: new Stroke({ color: '#ffffff', width: 3 }),
				overflow: true
			})
		});
	}

	function withName(label: Style, feature: FeatureLike): Style {
		label.getText()?.setText(String(feature.get('stand') ?? ''));
		return label;
	}

	/**
	 * Attachment: the OpenLayers map lives as long as the panel is open. Nothing reactive is
	 * read here directly, so the map is built once; the effects below keep it in step with
	 * the map state.
	 */
	function createMap(target: HTMLElement) {
		const view = new View({
			center: fromLonLat(ESTONIA),
			zoom: 7,
			minZoom: 6,
			maxZoom: 18,
			enableRotation: false
		});

		const basemapLayers = BASEMAPS.map(({ id, urls }) => ({
			id,
			layers: urls.map(
				(url) =>
					new TileLayer({
						visible: false,
						source: new XYZ({
							url,
							maxZoom: BASEMAP_MAX_ZOOM,
							attributions: BASEMAP_ATTRIBUTION,
							attributionsCollapsible: false
						})
					})
			)
		}));

		// Stands: filled by main species group (spec 05 §4), a darker outline of the same colour
		// so borders show on both basemaps, names only when zoomed in.
		const labelMaxResolution = view.getResolutionForZoom(LABEL_MIN_ZOOM) * 1.001;
		const speciesStyles: Partial<Record<SpeciesGroupId, Style>> = {};
		function standShape(feature: FeatureLike): Style {
			const group = speciesGroup(feature.get('main_species_code'));
			return (speciesStyles[group.id] ??= new Style({
				fill: new Fill({ color: withAlpha(group.color, 0.45) }),
				stroke: new Stroke({ color: darken(group.color, 0.6), width: 1 })
			}));
		}
		const standName = standLabel();
		const standsSource = new VectorSource();
		const standsLayer = new VectorLayer({
			source: standsSource,
			visible: false,
			declutter: true,
			style: (feature, resolution) =>
				resolution <= labelMaxResolution
					? [standShape(feature), withName(standName, feature)]
					: standShape(feature)
		});

		// Unit outlines (spec 07 §8.4). One unit: a dark outline on a white halo, readable on the
		// map and on the photo. A property's units: thinner and dashed, so the property's own
		// edge stands out.
		const unitStyle = [
			new Style({ stroke: new Stroke({ color: '#ffffff', width: 5 }) }),
			new Style({ stroke: new Stroke({ color: '#1c1917', width: 3 }) })
		];
		const propertyUnitStyle = [
			new Style({ stroke: new Stroke({ color: '#ffffff', width: 3 }) }),
			new Style({ stroke: new Stroke({ color: '#1c1917', width: 1.5, lineDash: [6, 4] }) })
		];
		const parcelSource = new VectorSource();
		const parcelLayer = new VectorLayer({ source: parcelSource, style: unitStyle });

		// A property's cadastral numbers, when zoomed in. Their own layer below the stands, so
		// decluttering lets the stand names win (higher layers have priority).
		const unitName = standLabel();
		const unitLabelLayer = new VectorLayer({
			source: parcelSource,
			visible: false,
			declutter: true,
			style: (feature, resolution) => {
				if (resolution > labelMaxResolution) return undefined;
				unitName.getText()?.setText(String(feature.get('cadastral_id') ?? ''));
				return unitName;
			}
		});

		// The property's outer boundary: the single-unit style, above the dashed unit outlines.
		const propertySource = new VectorSource();
		const propertyLayer = new VectorLayer({ source: propertySource, style: unitStyle });

		// Search matches: their own colour (not used by parcels, stands or the highlight).
		const matchesSource = new VectorSource();
		const matchesLayer = new VectorLayer({
			source: matchesSource,
			style: [
				new Style({ stroke: new Stroke({ color: '#ffffff', width: 4 }) }),
				new Style({
					fill: new Fill({ color: withAlpha(MATCH_COLOR, 0.15) }),
					stroke: new Stroke({ color: MATCH_COLOR, width: 2 })
				})
			]
		});

		// Highlighted stand: a red outline on a white halo, no fill, so the species colour
		// underneath stays visible; always named. Decluttered together with the stands layer
		// and above it, so its name wins over the same stand's own label.
		const highlightShape = [
			new Style({ stroke: new Stroke({ color: '#ffffff', width: 7 }) }),
			new Style({ stroke: new Stroke({ color: '#dc2626', width: 4 }) })
		];
		const highlightName = standLabel();
		const highlightSource = new VectorSource();
		const highlightLayer = new VectorLayer({
			source: highlightSource,
			declutter: true,
			style: (feature) => [...highlightShape, withName(highlightName, feature)]
		});

		// One numbered marker per match, on top of everything and never decluttered, so
		// far-apart matches show at country scale while their outlines are too small to see.
		const markerStyles: Record<number, Style> = {};
		function markerStyle(n: number): Style {
			let style = markerStyles[n];
			if (!style) {
				style = new Style({
					image: new Circle({
						radius: 11,
						fill: new Fill({ color: MATCH_COLOR }),
						stroke: new Stroke({ color: '#ffffff', width: 2 })
					}),
					text: new Text({
						text: String(n),
						font: '700 12px system-ui, sans-serif',
						fill: new Fill({ color: '#ffffff' })
					})
				});
				markerStyles[n] = style;
			}
			return style;
		}
		const markerSource = new VectorSource();
		const markerLayer = new VectorLayer({
			source: markerSource,
			style: (feature) => markerStyle(Number(feature.get('n')))
		});

		const created = new OlMap({
			target,
			view,
			layers: [
				...basemapLayers.flatMap((b) => b.layers),
				unitLabelLayer,
				standsLayer,
				parcelLayer,
				propertyLayer,
				matchesLayer,
				highlightLayer,
				markerLayer
			]
		});

		/** The stand under `pixel`: the highlighted one first, then the visible stands. */
		function standAt(pixel: Pixel): FeatureLike | null {
			return (
				created.forEachFeatureAtPixel(pixel, (feature) => feature, {
					hitTolerance: 4,
					layerFilter: (layer) =>
						layer === highlightLayer || (layer === standsLayer && standsLayer.getVisible())
				}) ?? null
			);
		}

		/** The search match marker under `pixel`, if any. */
		function markerAt(pixel: Pixel): MatchMarker | null {
			const feature = created.forEachFeatureAtPixel(pixel, (f) => f, {
				hitTolerance: 2,
				layerFilter: (layer) => layer === markerLayer
			});
			const n = feature?.get('n');
			return markers.find((m) => m.n === n) ?? null;
		}

		created.on('singleclick', (event) => {
			const marker = markerAt(event.pixel);
			if (marker) {
				zoomToMatch?.(marker);
				return;
			}
			const feature = standAt(event.pixel);
			if (!feature) {
				closePopup();
				return;
			}
			const props = feature.getProperties();
			// Mark the clicked stand too; no zoom: the user is already looking at it.
			if (typeof props.stand === 'string') map.highlightStand(props.stand, props.cadastral_id);
			openPopup(
				{
					stand: props.stand,
					main_species_code: props.main_species_code ?? null,
					main_species: props.main_species ?? null,
					area_ha: props.area_ha ?? null,
					// A property's stands carry their unit: the popup asks for that one's stand.
					cadastral_id: props.cadastral_id
				},
				event.coordinate
			);
		});
		created.on('pointermove', (event) => {
			if (event.dragging) return;
			target.style.cursor = markerAt(event.pixel) || standAt(event.pixel) ? 'pointer' : '';
		});

		const sources: Record<MapLayer, VectorSource> = {
			parcel: parcelSource,
			property: propertySource,
			stands: standsSource,
			stand: highlightSource,
			matches: matchesSource
		};

		// A hidden layer still has its features, so fitting works the same with it hidden.
		function fit(layer: MapLayer, duration: number) {
			fitExtent(sources[layer].getExtent(), duration);
		}

		function fitExtent(extent: number[] | null, duration: number) {
			if (!extent || isEmpty(extent)) return; // nothing there
			view.fit(extent, { padding: [40, 40, 40, 40], maxZoom: 17, duration });
		}

		zoomToMatch = (marker) => fitExtent(toView(marker.extent), 300);

		$effect(() => {
			for (const { id, layers } of basemapLayers) {
				for (const layer of layers) layer.setVisible(id === basemap);
			}
		});
		$effect(() => setFeatures(parcelSource, map.parcel));
		$effect(() => setFeatures(propertySource, map.property));
		$effect(() => setFeatures(standsSource, map.stands));
		$effect(() => setFeatures(matchesSource, map.matches));
		$effect(() => setFeatures(highlightSource, map.highlight?.geojson ?? null));
		$effect(() => {
			markerSource.clear();
			markerSource.addFeatures(
				markers.map(({ n, center }) => new Feature({ geometry: new Point(fromLonLat(center)), n }))
			);
		});
		$effect(() => {
			const ofProperty = map.kind === 'property';
			parcelLayer.setStyle(ofProperty ? propertyUnitStyle : unitStyle);
			parcelLayer.setVisible(map.unitsVisible);
			unitLabelLayer.setVisible(ofProperty && map.unitsVisible);
		});
		$effect(() => propertyLayer.setVisible(map.propertyVisible));
		$effect(() => standsLayer.setVisible(map.standsVisible));
		// Another unit, property or search (or a new conversation): the popup's stand is gone.
		$effect(() => {
			void map.scope;
			untrack(closePopup);
		});

		// Zooming. Runs after the effects above (they were created first), so the sources
		// already hold the new features. Depends on `fitTarget` only: other state changes
		// don't move the map.
		let opening = true;
		$effect(() => {
			const requested = map.fitTarget;
			untrack(() => {
				if (opening) {
					// On opening: the most specific thing there is.
					opening = false;
					fit(map.highlight ? 'stand' : map.matches ? 'matches' : 'parcel', 0);
				} else if (requested) {
					fit(requested, 300);
				}
				if (requested) map.consumeFit();
			});
		});

		olMap = created;
		return () => {
			olMap = null;
			zoomToMatch = null;
			created.setTarget(undefined);
		};
	}

	function onkeydown(event: KeyboardEvent) {
		if (event.key !== 'Escape') return;
		// The popup first, the panel on the next Escape.
		if (popup) closePopup();
		else onclose();
	}

	/**
	 * Opening and closing. Side by side (`lg`), the panel grows from the right edge while the
	 * chat column narrows; its content keeps its final width (pinned right), so the map is
	 * the right size from the first frame. Full screen, the panel slides in from the right.
	 */
	function panelTransition(node: HTMLElement): TransitionConfig {
		if (matchMedia('(prefers-reduced-motion: reduce)').matches) return { duration: 0 };
		if (matchMedia('(min-width: 64rem)').matches) {
			return slide(node, { axis: 'x', duration: 280, easing: cubicOut });
		}
		return fly(node, { x: node.offsetWidth, opacity: 1, duration: 260, easing: cubicOut });
	}
</script>

<svelte:window {onkeydown} />

<!-- `global`: the panel is shown by an {#if} in the parent, not in this component. -->
<aside
	transition:panelTransition|global
	class="fixed inset-0 z-20 bg-white lg:relative lg:inset-auto lg:z-auto lg:w-[min(56rem,55%)] lg:shrink-0 lg:overflow-hidden lg:border-l lg:border-stone-200"
	aria-labelledby="map-panel-title"
>
	<!-- At its final width from the start, pinned to the right edge while the panel opens.
	     `cqw`: 55% of the chat row (the container in ChatPanel), not of the window, which
	     also holds the history sidebar. -->
	<div class="flex h-full flex-col lg:absolute lg:inset-y-0 lg:right-0 lg:w-[min(56rem,55cqw)]">
		<!-- Like the chat header next to it: same surface, 60px with its hairline. -->
		<header
			class="flex h-15 shrink-0 items-center justify-between gap-4 border-b border-stone-200 bg-stone-50 pr-3 pl-4"
		>
			<h2 id="map-panel-title" class="truncate text-base font-semibold text-stone-800">
				Kaart
				{#if title}
					<span class="font-normal text-stone-500">· {title}</span>
				{/if}
			</h2>
			<button
				type="button"
				onclick={onclose}
				{@attach (button) => button.focus()}
				aria-label="Sulge kaart"
				title="Sulge kaart"
				class="grid size-9 shrink-0 place-items-center rounded-lg text-stone-500 hover:bg-stone-200/70 hover:text-stone-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
			>
				<svg
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					class="size-5"
					aria-hidden="true"
				>
					<path d="M6 6l12 12M18 6 6 18" />
				</svg>
			</button>
		</header>

		<div class="relative min-h-0 flex-1">
			<div {@attach createMap} class="map h-full w-full" role="region" aria-label="Kaart"></div>

			<div
				class="absolute top-2 left-2 flex flex-col gap-2 rounded-lg border border-stone-200 bg-white/95 p-2 text-sm text-stone-700 shadow-sm"
			>
				<div
					class="flex overflow-hidden rounded-md border border-stone-300"
					role="group"
					aria-label="Aluskaart"
				>
					{#each BASEMAPS as { id, label } (id)}
						<button
							type="button"
							onclick={() => (basemap = id)}
							aria-pressed={basemap === id}
							class="px-3 py-1 font-medium hover:bg-stone-100 aria-pressed:bg-emerald-800 aria-pressed:text-white"
						>
							{label}
						</button>
					{/each}
				</div>

				{#if map.kind === 'search'}
					<!-- The matches are the whole map: a list instead of layer checkboxes. A row
					     zooms to its match; choosing one happens in the chat. -->
					<ol class="flex max-h-64 flex-col overflow-y-auto" aria-label="Otsingu vasted">
						{#each markers as marker (marker.n)}
							<li>
								<button
									type="button"
									onclick={() => zoomToMatch?.(marker)}
									title="Näita kaardil"
									class="flex w-full items-center gap-2 rounded px-0.5 py-0.5 text-left hover:bg-stone-100"
								>
									<span
										class="grid size-5 shrink-0 place-items-center rounded-full text-xs font-bold text-white"
										style:background-color={MATCH_COLOR}
										aria-hidden="true">{marker.n}</span
									>
									<span class="truncate">
										<span class="sr-only">{marker.n}.</span>
										{marker.label}
									</span>
								</button>
							</li>
						{/each}
					</ol>
				{:else}
					{@const ofProperty = map.kind === 'property'}
					{#if ofProperty}
						<label class="flex items-center gap-2 px-0.5 has-disabled:text-stone-400">
							<input
								type="checkbox"
								bind:checked={map.propertyVisible}
								disabled={!map.property}
								class={CHECKBOX_CLASS}
							/>
							Kinnistu
						</label>
					{/if}
					{#if map.kind !== null}
						<label class="flex items-center gap-2 px-0.5 has-disabled:text-stone-400">
							<input
								type="checkbox"
								bind:checked={map.unitsVisible}
								disabled={!map.parcel}
								class={CHECKBOX_CLASS}
							/>
							{ofProperty ? 'Katastriüksused' : 'Katastriüksus'}
						</label>
					{/if}
					<div class="flex items-center gap-2 px-0.5">
						<label class="flex items-center gap-2 has-disabled:text-stone-400">
							<input
								type="checkbox"
								checked={map.standsVisible}
								disabled={!map.canLoadStands || map.standsStatus === 'empty'}
								onchange={(event) => map.setStandsVisible(event.currentTarget.checked)}
								class={CHECKBOX_CLASS}
							/>
							{map.standsStatus === 'loading' ? 'Eraldised (laen…)' : 'Eraldised'}
						</label>
						<span class="text-xs" aria-live="polite">
							{#if map.standsStatus === 'empty'}
								<span class="text-stone-500">Eraldisi pole</span>
							{:else if map.standsStatus === 'error'}
								<span class="text-red-700">Laadimine ebaõnnestus</span>
							{/if}
						</span>
					</div>
				{/if}

				{#if map.standsVisible && legend.length > 0}
					<ul
						class="flex flex-col gap-1 border-t border-stone-200 px-0.5 pt-2 text-xs"
						aria-label="Peapuuliigid"
					>
						{#each legend as row (row.group.id)}
							<li class="flex items-center gap-2">
								<span
									class="size-3 shrink-0 rounded-sm border"
									style:background-color={withAlpha(row.group.color, 0.7)}
									style:border-color={darken(row.group.color, 0.6)}
								></span>
								<span class="flex-1">{row.group.label}</span>
								<span class="text-stone-500 tabular-nums">{row.area}</span>
							</li>
						{/each}
					</ul>
				{/if}

				{#if map.highlight}
					<div class="flex items-center gap-2 border-t border-stone-200 px-0.5 pt-2 text-xs">
						<span
							class="size-3 shrink-0 rounded-sm border-2 border-red-600 bg-white"
							aria-hidden="true"
						></span>
						<span class="flex-1">
							Esile tõstetud: <span class="font-medium">{map.highlight.name}</span>
						</span>
						<button
							type="button"
							onclick={() => map.clearHighlight()}
							aria-label="Eemalda esiletõstmine"
							title="Eemalda esiletõstmine"
							class="rounded px-1.5 text-stone-500 hover:bg-stone-100 hover:text-stone-800"
						>
							✕
						</button>
					</div>
				{/if}
			</div>

			<!-- The stand popup: an OpenLayers overlay, positioned at the clicked point. -->
			<div {@attach attachPopup}>
				{#if popup}
					{@const summary = standSummary(popup.props)}
					<div
						class="relative w-64 rounded-lg border border-stone-200 bg-white p-3 text-sm text-stone-700 shadow-lg"
						role="dialog"
						aria-label="Eraldis {popup.props.stand}"
					>
						<button
							type="button"
							{@attach (button) => on(button, 'click', closePopup)}
							aria-label="Sulge"
							class="absolute top-1.5 right-1.5 rounded px-1.5 text-stone-500 hover:bg-stone-100 hover:text-stone-800"
						>
							✕
						</button>
						<p class="pr-6 font-semibold text-stone-900">{popup.props.stand}</p>
						{#if summary}
							<p class="text-stone-600">{summary}</p>
						{/if}

						<div
							class="mt-2 max-h-64 overflow-y-auto border-t border-stone-100 pt-2"
							aria-live="polite"
						>
							{#if popup.status === 'loading'}
								<p class="text-stone-500">Laen koosseisu…</p>
							{:else if popup.status === 'error'}
								<p class="text-red-700">{popup.error}</p>
							{:else if popup.composition}
								{@const footer = compositionFooter(popup.composition)}
								{#each popupStoreys(popup.composition) as storey, index (index)}
									<p class="font-medium text-stone-800">{storey.heading}</p>
									<ul class="mb-1.5 text-stone-600">
										{#each storey.species as line, row (row)}
											<li>{line}</li>
										{/each}
									</ul>
								{:else}
									<p class="text-stone-500">Registris pole koosseisu andmeid.</p>
								{/each}
								{#if footer}
									<p class="mt-1 text-xs text-stone-500">{footer}</p>
								{/if}
							{/if}
						</div>

						<span
							class="absolute -bottom-1.5 left-1/2 size-3 -translate-x-1/2 rotate-45 border-r border-b border-stone-200 bg-white"
							aria-hidden="true"
						></span>
					</div>
				{/if}
			</div>
		</div>
	</div>
</aside>

<style>
	/* Our controls sit in the top-left corner: move the zoom buttons to the right. */
	.map :global(.ol-zoom) {
		right: 0.5em;
		left: auto;
	}
</style>
