<script lang="ts">
	import 'ol/ol.css';
	import { isEmpty } from 'ol/extent';
	import type { FeatureLike } from 'ol/Feature';
	import GeoJSON from 'ol/format/GeoJSON';
	import TileLayer from 'ol/layer/Tile';
	import VectorLayer from 'ol/layer/Vector';
	import OlMap from 'ol/Map';
	import { fromLonLat } from 'ol/proj';
	import VectorSource from 'ol/source/Vector';
	import XYZ from 'ol/source/XYZ';
	import { Fill, Stroke, Style, Text } from 'ol/style';
	import View from 'ol/View';
	import { untrack } from 'svelte';
	import type { FeatureCollection, MapLayer } from '#lib/chat/types.js';
	import {
		BASEMAP_ATTRIBUTION,
		BASEMAP_MAX_ZOOM,
		BASEMAPS,
		DEFAULT_BASEMAP,
		type BasemapId
	} from '#lib/map/basemaps.js';
	import type { MapState } from '#lib/map/state.svelte.js';

	interface Props {
		map: MapState;
		onclose: () => void;
	}

	let { map, onclose }: Props = $props();

	let basemap = $state<BasemapId>(DEFAULT_BASEMAP);

	const ESTONIA = [25.0, 58.6]; // lon, lat
	const LABEL_MIN_ZOOM = 14;
	const LABEL_FONT = '600 12px system-ui, sans-serif';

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

		// Stands: thin emerald outlines, names only when zoomed in.
		const labelMaxResolution = view.getResolutionForZoom(LABEL_MIN_ZOOM) * 1.001;
		const standShape = new Style({
			stroke: new Stroke({ color: '#047857', width: 1 }),
			fill: new Fill({ color: 'rgba(16, 185, 129, 0.15)' })
		});
		const standName = standLabel();
		const standsSource = new VectorSource();
		const standsLayer = new VectorLayer({
			source: standsSource,
			visible: false,
			declutter: true,
			style: (feature, resolution) =>
				resolution <= labelMaxResolution ? [standShape, withName(standName, feature)] : standShape
		});

		// Parcel: a dark outline on a white halo, readable on the map and on the photo.
		const parcelSource = new VectorSource();
		const parcelLayer = new VectorLayer({
			source: parcelSource,
			style: [
				new Style({ stroke: new Stroke({ color: '#ffffff', width: 5 }) }),
				new Style({ stroke: new Stroke({ color: '#1c1917', width: 3 }) })
			]
		});

		// Highlighted stand: amber, always named. Decluttered together with the stands layer
		// and above it, so its name wins over the same stand's own label.
		const highlightShape = new Style({
			stroke: new Stroke({ color: '#d97706', width: 3 }),
			fill: new Fill({ color: 'rgba(245, 158, 11, 0.3)' })
		});
		const highlightName = standLabel();
		const highlightSource = new VectorSource();
		const highlightLayer = new VectorLayer({
			source: highlightSource,
			declutter: true,
			style: (feature) => [highlightShape, withName(highlightName, feature)]
		});

		const olMap = new OlMap({
			target,
			view,
			layers: [...basemapLayers.flatMap((b) => b.layers), standsLayer, parcelLayer, highlightLayer]
		});

		const sources: Record<MapLayer, VectorSource> = {
			parcel: parcelSource,
			stands: standsSource,
			stand: highlightSource
		};

		function fit(layer: MapLayer, duration: number) {
			const extent = sources[layer].getExtent();
			if (!extent || isEmpty(extent)) return; // nothing on that layer
			view.fit(extent, { padding: [40, 40, 40, 40], maxZoom: 17, duration });
		}

		$effect(() => {
			for (const { id, layers } of basemapLayers) {
				for (const layer of layers) layer.setVisible(id === basemap);
			}
		});
		$effect(() => setFeatures(parcelSource, map.parcel));
		$effect(() => setFeatures(standsSource, map.stands));
		$effect(() => standsLayer.setVisible(map.standsVisible));
		$effect(() => setFeatures(highlightSource, map.highlight?.geojson ?? null));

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
					fit(map.highlight ? 'stand' : 'parcel', 0);
				} else if (requested) {
					fit(requested, 300);
				}
				if (requested) map.consumeFit();
			});
		});

		return () => olMap.setTarget(undefined);
	}

	function onkeydown(event: KeyboardEvent) {
		if (event.key === 'Escape') onclose();
	}
</script>

<svelte:window {onkeydown} />

<aside
	class="fixed inset-0 z-20 flex flex-col bg-white lg:static lg:z-auto lg:w-[min(56rem,55%)] lg:shrink-0 lg:border-l lg:border-stone-200"
	aria-labelledby="map-panel-title"
>
	<header class="flex items-center justify-between gap-4 border-b border-stone-200 px-4 py-3">
		<h2 id="map-panel-title" class="truncate text-lg font-semibold text-stone-800">
			Kaart
			{#if map.cadastralId}
				<span class="font-normal text-stone-500">· {map.cadastralId}</span>
			{/if}
		</h2>
		<button
			type="button"
			onclick={onclose}
			{@attach (button) => button.focus()}
			aria-label="Sulge kaart"
			class="rounded-lg px-2.5 py-1 text-stone-600 hover:bg-stone-100"
		>
			✕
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

			<div class="flex items-center gap-2 px-0.5">
				<label class="flex items-center gap-2 has-disabled:text-stone-400">
					<input
						type="checkbox"
						checked={map.standsVisible}
						disabled={map.cadastralId === null || map.standsStatus === 'empty'}
						onchange={(event) => map.setStandsVisible(event.currentTarget.checked)}
						class="rounded border-stone-400 text-emerald-700 focus:ring-emerald-700 disabled:border-stone-300"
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
