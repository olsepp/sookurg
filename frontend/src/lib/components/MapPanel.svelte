<script lang="ts">
	import 'ol/ol.css';
	import { isEmpty } from 'ol/extent';
	import Feature, { type FeatureLike } from 'ol/Feature';
	import GeoJSON from 'ol/format/GeoJSON';
	import LineString from 'ol/geom/LineString';
	import MultiPolygon from 'ol/geom/MultiPolygon';
	import Point from 'ol/geom/Point';
	import Polygon from 'ol/geom/Polygon';
	import TileLayer from 'ol/layer/Tile';
	import PointerInteraction from 'ol/interaction/Pointer';
	import VectorLayer from 'ol/layer/Vector';
	import OlMap from 'ol/Map';
	import Overlay from 'ol/Overlay';
	import type { Pixel } from 'ol/pixel';
	import { fromLonLat, toLonLat, transformExtent } from 'ol/proj';
	import VectorSource from 'ol/source/Vector';
	import XYZ from 'ol/source/XYZ';
	import { Circle, Fill, RegularShape, Stroke, Style, Text } from 'ol/style';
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
	import {
		crossesOutline,
		distanceMeters,
		formatArea,
		formatDistance,
		MAX_AREAS,
		MAX_MEASUREMENTS,
		MEASURE_UNITS,
		ON_OUTLINE,
		outlinesOf,
		snap,
		type BorderSide,
		type LonLat,
		type Outline,
		type OutlineOwner,
		type PointHandle,
		type Snapped
	} from '#lib/map/measure.js';
	import { mapTitle, matchMarkers, type Extent, type MatchMarker } from '#lib/map/panel.js';
	import {
		compositionFooter,
		popupStoreys,
		protectionLines,
		protectionRows,
		standSummary,
		type ProtectionRow
	} from '#lib/map/popup.js';
	import {
		legendBorder,
		PROTECTION_ATTRIBUTION,
		PROTECTION_STYLES,
		protectionLegend,
		protectionZIndex,
		splitProtection,
		type ProtectionFeature,
		type ProtectionKind,
		type ProtectionProperties,
		type ProtectionStyle
	} from '#lib/map/protection.js';
	import {
		darken,
		legendRows,
		speciesGroup,
		withAlpha,
		type SpeciesGroupId
	} from '#lib/map/species.js';
	import type { MapState, MapTool } from '#lib/map/state.svelte.js';

	interface Props {
		map: MapState;
		onclose: () => void;
	}

	let { map, onclose }: Props = $props();

	let basemap = $state<BasemapId>(DEFAULT_BASEMAP);

	/** The legend of the stands on the map: species groups by total area. */
	const legend = $derived(map.stands ? legendRows(map.stands.features) : []);
	/** The legend of the protection layer: one row per kind present. */
	const protectionLegendRows = $derived(
		map.protection ? protectionLegend(map.protection.features) : []
	);
	/** What follows "Kaart" in the header, per scope. */
	const title = $derived(mapTitle(map.kind, map.scope, map.parcel));
	/** The search matches' numbered markers, also listed in the control box. */
	const markers = $derived(matchMarkers(map.matches));

	/** The tool buttons, in order: icons, with `label` as their name and `title` as tooltip. */
	const TOOLS: { id: MapTool; label: string; title: string }[] = [
		{ id: 'select', label: 'Vali', title: 'Vali: liiguta kaarti ja vali eraldisi' },
		{ id: 'measure', label: 'Mõõda kaugust', title: 'Mõõda kahe punkti kaugust' },
		{ id: 'area', label: 'Mõõda pindala', title: 'Mõõda ala pindala' }
	];

	function chooseTool(tool: MapTool) {
		// Clicks now place points: a stand popup would only be in the way.
		if (tool !== 'select') closePopup();
		refusal = null;
		map.setTool(tool);
	}

	/**
	 * What the area tool says in red: the pointer would add (or a click tried to add) a side
	 * that crosses another (`sides`), or a click tried to end the line on an outline that it
	 * crosses (`border`, spec 10 §6.2).
	 */
	let refusal = $state<'sides' | 'border' | null>(null);
	/** Finished lines and areas together, for "Eemalda kõik". */
	const totalMeasured = $derived(map.measurements.length + map.areas.length);

	/** Set once the map exists: zoom to a search match (its row or marker was clicked). */
	let zoomToMatch: ((marker: MatchMarker) => void) | null = null;

	/** The open stand popup: the clicked stand's properties, then its composition. */
	interface Popup {
		props: Partial<StandProperties> & { cadastral_id?: string };
		status: 'loading' | 'ready' | 'error';
		composition: StandComposition | null;
		error: string | null;
		/** The protection at the clicked point, while that layer is on: one line each. */
		protection: string[];
	}
	let popup = $state.raw<Popup | null>(null);
	/** The open protection popup (spec 08 §8.4): what is protected at the clicked point. */
	let protectionPopup = $state.raw<ProtectionRow[] | null>(null);
	/** Set once the map exists; the popup's overlay is attached to it. */
	let olMap = $state.raw<OlMap | null>(null);
	let popupOverlay: Overlay | null = null;
	let popupRequest: AbortController | null = null;

	/** Open the popup for a stand at `coordinate` and load its composition. */
	function openPopup(props: Popup['props'], coordinate: number[], protection: string[] = []) {
		closePopup();
		const cadastralId = map.standUnit(props.cadastral_id);
		if (!props.stand || !cadastralId) return;

		const controller = new AbortController();
		popupRequest = controller;
		popup = { props, status: 'loading', composition: null, error: null, protection };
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

	/** Open the protection popup at `coordinate`. */
	function openProtectionPopup(rows: ProtectionRow[], coordinate: number[]) {
		closePopup();
		protectionPopup = rows;
		popupOverlay?.setPosition(coordinate);
	}

	function closePopup() {
		popupRequest?.abort();
		popupRequest = null;
		popup = null;
		protectionPopup = null;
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
	/** The measured lines and areas: a colour no other layer uses. */
	const MEASURE_COLOR = '#c026d3';
	/** A side that may not be added: it would cross another side. */
	const BLOCKED_COLOR = '#dc2626';
	/**
	 * How close (px) a click must be to the first point to close an area, and to an outline's
	 * corner or edge to snap onto it (spec 10 §5.1).
	 */
	const SNAP_PIXELS = 10;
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

		// Nature protection (spec 08 §8.2), from `PROTECTION_STYLES`: the areas, zones and key
		// habitats below the stands, so the stand colours stay on top; the protected objects
		// above the unit outlines. A fill of 0 is still drawn, transparent, so a click inside a
		// kaitseala hits it.
		const protectionStyles: Partial<Record<ProtectionKind, Style>> = {};
		function protectionMarker(spec: ProtectionStyle): RegularShape | Circle | undefined {
			const fill = new Fill({ color: spec.color });
			const stroke = new Stroke({ color: '#ffffff', width: 1.5 });
			if (spec.marker === 'square') {
				return new RegularShape({ points: 4, radius: 6, angle: Math.PI / 4, fill, stroke });
			}
			if (spec.marker === 'circle') return new Circle({ radius: 4.5, fill, stroke });
			return undefined;
		}
		function protectionStyle(feature: FeatureLike): Style | undefined {
			const kind = feature.get('kind') as ProtectionKind;
			const spec = PROTECTION_STYLES[kind];
			if (!spec) return undefined;
			if (!protectionStyles[kind]) {
				const stroke = new Stroke({
					color: spec.color,
					width: spec.width,
					lineDash: spec.dash ? [...spec.dash] : undefined
				});
				const fill = new Fill({ color: withAlpha(spec.color, spec.fill) });
				protectionStyles[kind] = new Style({
					stroke,
					fill,
					zIndex: protectionZIndex(kind),
					// Points: a small square (objects) or circle (species sites); ignored for
					// polygons of the kind.
					image: protectionMarker(spec)
				});
			}
			return protectionStyles[kind];
		}
		const protectionAreasSource = new VectorSource({ attributions: PROTECTION_ATTRIBUTION });
		const protectionAreasLayer = new VectorLayer({
			source: protectionAreasSource,
			visible: false,
			style: protectionStyle
		});
		const protectionObjectsSource = new VectorSource({ attributions: PROTECTION_ATTRIBUTION });
		const protectionObjectsLayer = new VectorLayer({
			source: protectionObjectsSource,
			visible: false,
			style: protectionStyle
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

		// The measured lines with their distance at the middle (and their number in the list,
		// once there are several), never decluttered. Areas: filled, each side's length at its
		// middle and the area inside. What follows the pointer (the line being drawn, the
		// area's preview, the ring around the first point when a click would close the area) is
		// in a layer of its own, as it changes with every pointer move.
		const halo = new Style({ stroke: new Stroke({ color: '#ffffff', width: 5 }) });
		const measureLine = [
			halo,
			new Style({ stroke: new Stroke({ color: MEASURE_COLOR, width: 2.5 }) })
		];
		const measureDraft = [
			halo,
			new Style({ stroke: new Stroke({ color: MEASURE_COLOR, width: 2.5, lineDash: [8, 6] }) })
		];
		const blockedDraft = [
			halo,
			new Style({ stroke: new Stroke({ color: BLOCKED_COLOR, width: 2.5, lineDash: [8, 6] }) })
		];
		// A dragged point makes the sides cross: the area (or the area being drawn) in red.
		const blockedLine = [
			halo,
			new Style({ stroke: new Stroke({ color: BLOCKED_COLOR, width: 2.5 }) })
		];
		const blockedArea = [
			halo,
			new Style({
				fill: new Fill({ color: withAlpha(BLOCKED_COLOR, 0.15) }),
				stroke: new Stroke({ color: BLOCKED_COLOR, width: 2.5 })
			})
		];
		const areaShape = [
			halo,
			new Style({
				fill: new Fill({ color: withAlpha(MEASURE_COLOR, 0.18) }),
				stroke: new Stroke({ color: MEASURE_COLOR, width: 2.5 })
			})
		];
		const areaPreview = new Style({ fill: new Fill({ color: withAlpha(MEASURE_COLOR, 0.1) }) });
		// The two sides to choose between (spec 10 §6.3): the one under the pointer stronger.
		const choiceStroke = new Stroke({ color: MEASURE_COLOR, width: 2, lineDash: [8, 6] });
		const choiceSide = [
			halo,
			new Style({ fill: new Fill({ color: withAlpha(MEASURE_COLOR, 0.12) }), stroke: choiceStroke })
		];
		const choiceSideHover = [
			halo,
			new Style({ fill: new Fill({ color: withAlpha(MEASURE_COLOR, 0.4) }), stroke: choiceStroke })
		];
		const measurePoint = new Style({
			image: new Circle({
				radius: 5,
				fill: new Fill({ color: '#ffffff' }),
				stroke: new Stroke({ color: MEASURE_COLOR, width: 2.5 })
			})
		});
		const snapRing = new Style({
			image: new Circle({
				radius: 9,
				fill: new Fill({ color: withAlpha(MEASURE_COLOR, 0.25) }),
				stroke: new Stroke({ color: MEASURE_COLOR, width: 2.5 })
			})
		});
		// A point that would snap onto an edge: smaller than on a corner (spec 10 §5.3), still
		// showing around a dragged point.
		const snapEdgeRing = new Style({
			image: new Circle({
				radius: 7,
				fill: new Fill({ color: withAlpha(MEASURE_COLOR, 0.25) }),
				stroke: new Stroke({ color: MEASURE_COLOR, width: 2 })
			})
		});
		const measureLabel = new Style({
			text: new Text({
				font: LABEL_FONT,
				fill: new Fill({ color: '#1c1917' }),
				backgroundFill: new Fill({ color: '#ffffff' }),
				backgroundStroke: new Stroke({ color: MEASURE_COLOR, width: 1.5 }),
				padding: [3, 6, 2, 6],
				overflow: true
			})
		});
		// The area, at a point inside the outline (the centre of a concave area can be outside).
		const areaLabel = new Style({
			geometry: (feature) => (feature.getGeometry() as Polygon).getInteriorPoint(),
			text: new Text({
				font: '700 13px system-ui, sans-serif',
				fill: new Fill({ color: '#ffffff' }),
				backgroundFill: new Fill({ color: MEASURE_COLOR }),
				padding: [4, 7, 3, 7],
				overflow: true
			})
		});
		/** `label` showing `value`, after the feature's number in the list if it has one. */
		function labelled(label: Style, feature: FeatureLike, value: string): Style {
			const n = feature.get('n');
			label.getText()?.setText(typeof n === 'number' ? `${n} · ${value}` : value);
			return label;
		}
		function measureStyle(feature: FeatureLike): Style | Style[] {
			// The unit is read when drawn, so the unit switch only has to redraw the layers.
			const unit = map.measureUnit;
			switch (feature.get('kind')) {
				case 'point':
					return measurePoint;
				case 'snap':
					return snapRing;
				case 'snap-edge':
					return snapEdgeRing;
				case 'preview':
					return areaPreview;
				case 'area':
					return [
						...(feature.get('blocked') ? blockedArea : areaShape),
						labelled(areaLabel, feature, formatArea(feature.get('m2'), unit))
					];
				case 'choice': {
					const shape = feature.get('blocked')
						? blockedArea
						: feature.get('hover')
							? choiceSideHover
							: choiceSide;
					return [...shape, labelled(areaLabel, feature, formatArea(feature.get('m2'), unit))];
				}
				case 'side':
					// A finished area's side: the outline is the area's, only the length here.
					return labelled(measureLabel, feature, formatDistance(feature.get('meters'), unit));
			}
			const draft = feature.get('draft');
			const line = feature.get('blocked')
				? draft
					? blockedDraft
					: blockedLine
				: draft
					? measureDraft
					: measureLine;
			return [
				...line,
				labelled(measureLabel, feature, formatDistance(feature.get('meters'), unit))
			];
		}
		/** A measured point (an end of a line, a corner of an area) that can be grabbed. */
		function point(coordinate: number[], handle: PointHandle): Feature {
			return new Feature({ geometry: new Point(coordinate), kind: 'point', handle });
		}
		const measureSource = new VectorSource();
		const measureLayer = new VectorLayer({ source: measureSource, style: measureStyle });
		const draftSource = new VectorSource();
		const draftLayer = new VectorLayer({ source: draftSource, style: measureStyle });

		/** The pointer over the map (view projection); null while it is outside. */
		let pointer: number[] | null = null;
		/** Alt is held down: no snapping (spec 10 §5.4). */
		let altHeld = false;
		/** Where the dragged line end snapped to, for its ring; null when it didn't. */
		let dragSnap: Snapped | null = null;

		/** Whether `coordinate` (view) is within `SNAP_PIXELS` of `other` on the screen. */
		function near(coordinate: number[], other: LonLat): boolean {
			const a = created.getPixelFromCoordinate(coordinate);
			const b = created.getPixelFromCoordinate(fromLonLat(other));
			if (!a || !b) return false;
			return Math.hypot(a[0] - b[0], a[1] - b[1]) <= SNAP_PIXELS;
		}

		/** A click at `coordinate` (view) would close the area being drawn. */
		function closesArea(coordinate: number[]): boolean {
			return map.canCloseArea && near(coordinate, map.areaPoints[0]);
		}

		/** The sides being chosen between as polygons on the view, kept while they stay. */
		let choiceShapes: { sides: readonly BorderSide[]; polygons: Polygon[] } | null = null;
		function sidePolygons(sides: readonly BorderSide[]): Polygon[] {
			if (choiceShapes?.sides !== sides) {
				const polygons = sides.map((side) => {
					const corners = side.points.map((p) => fromLonLat(p));
					return new Polygon([[...corners, corners[0]]]);
				});
				choiceShapes = { sides, polygons };
			}
			return choiceShapes.polygons;
		}

		/**
		 * The side being chosen between that a click at `coordinate` (view) picks: a valid one
		 * it is inside, the smaller first (a line outside the outline makes one side hold the
		 * other). Null outside both, or when no side is being chosen.
		 */
		function sideAt(coordinate: number[]): number | null {
			const sides = map.areaChoice?.chosen.sides;
			if (!sides) return null;
			const polygons = sidePolygons(sides);
			for (const i of [1, 0]) {
				if (sides[i].valid && polygons[i].intersectsCoordinate(coordinate)) return i;
			}
			return null;
		}

		/** The outlines that `snapped` lies on, with their rings, for `addAreaPoint`. */
		function outlinesUnder(snapped: Snapped): Outline[] {
			const keys = new Set(snapped.on.map((position) => position.key));
			return outlinesNear(snapped.point, ON_OUTLINE).filter((outline) => keys.has(outline.key));
		}

		/**
		 * A click at `snapped` would end the area being drawn along an outline: it lies on one
		 * the first point lies on too, and the line isn't drawn freely.
		 */
		function endsOnBorder(snapped: Snapped | null): boolean {
			if (snapped === null || !map.canEndAlongOutline) return false;
			const start = map.areaStartOn;
			return snapped.on.some((p) => start.some((s) => s.key === p.key));
		}

		/**
		 * What follows the pointer: the line from the first point (line tool), or the area's
		 * next side with a preview of the area (area tool), red if the side would cross another.
		 * A ring where the point snaps to, also while a point is dragged.
		 */
		function drawDraft() {
			draftSource.clear();
			let crossing = false;
			let snapped: Snapped | null = null;
			const at = pointer;
			if (map.drag) {
				// Nothing follows the pointer but the dragged point.
				snapped = dragSnap;
			} else if (map.tool === 'area' && map.areaChoice) {
				// Both sides with their areas, numbered as their buttons.
				const sides = map.areaChoice.chosen.sides;
				const polygons = sidePolygons(sides);
				const hovered = at ? sideAt(at) : null;
				sides.forEach((side, i) => {
					draftSource.addFeature(
						new Feature({
							geometry: polygons[i],
							kind: 'choice',
							m2: side.squareMeters,
							n: i + 1,
							hover: i === hovered,
							blocked: !side.valid
						})
					);
				});
			} else if (
				at &&
				map.tool === 'measure' &&
				(map.measureStart !== null || map.canStartMeasurement)
			) {
				snapped = snapAt(at, altHeld);
				const end = snapped?.point ?? at;
				const from = map.measureStart;
				if (from) {
					draftSource.addFeature(
						new Feature({
							geometry: new LineString([fromLonLat(from), end]),
							draft: true,
							meters: distanceMeters(from, lonLat(end))
						})
					);
				}
			} else if (at && map.tool === 'area' && (map.areaPoints.length > 0 || map.canStartArea)) {
				const points = map.areaPoints;
				// Closing on the first point comes first; it has a ring of its own.
				const closing = closesArea(at);
				if (!closing) snapped = snapAt(at, altHeld);
				const corners = points.map((p) => fromLonLat(p));
				const next = closing ? corners[0] : (snapped?.point ?? at);
				if (points.length > 0) {
					const end = closing ? points[0] : lonLat(next);
					const last = points[points.length - 1];
					crossing = crossesOutline(points, end);
					const preview = closing ? corners : [...corners, next];
					// Ending on the outline: the area won't close straight back to the first point.
					if (preview.length >= 3 && !endsOnBorder(snapped)) {
						const ring = [...preview, preview[0]];
						draftSource.addFeature(new Feature({ geometry: new Polygon([ring]), kind: 'preview' }));
					}
					draftSource.addFeature(
						new Feature({
							geometry: new LineString([fromLonLat(last), next]),
							draft: true,
							blocked: crossing,
							meters: distanceMeters(last, end)
						})
					);
				}
				if (closing) {
					draftSource.addFeature(new Feature({ geometry: new Point(corners[0]), kind: 'snap' }));
				}
			}
			if (snapped) {
				const kind = snapped.corner ? 'snap' : 'snap-edge';
				draftSource.addFeature(new Feature({ geometry: new Point(snapped.point), kind }));
			}
			// A refused end stays said until the next click; a crossing side only while it would.
			refusal = crossing ? 'sides' : refusal === 'border' ? 'border' : null;
		}

		/**
		 * A click in the area tool (spec 10 §6.2): while choosing, pick the side clicked inside;
		 * else close the area, end the line on an outline, or add the next point, snapped
		 * (§6.1). `alt`: Alt was held, no snapping.
		 */
		function clickArea(coordinate: number[], alt: boolean) {
			if (map.areaChoice) {
				const side = sideAt(coordinate);
				if (side !== null) map.chooseSide(side);
				return; // a click outside both sides does nothing
			}
			const points = map.areaPoints;
			if (closesArea(coordinate)) {
				refusal = map.closeArea() ? null : 'sides';
				return;
			}
			// On the first or the last point: a double point, not a side.
			if (points.some((p, i) => (i === 0 || i === points.length - 1) && near(coordinate, p))) {
				return;
			}
			const snapped = snapAt(coordinate, alt);
			const point = lonLat(snapped?.point ?? coordinate);
			const outlines = snapped && points.length > 0 ? outlinesUnder(snapped) : [];
			const result = map.addAreaPoint(point, snapped?.on ?? [], outlines);
			// Said also without a hover (touch).
			refusal = result === 'sides' || result === 'border' ? result : null;
		}

		const created = new OlMap({
			target,
			view,
			layers: [
				...basemapLayers.flatMap((b) => b.layers),
				protectionAreasLayer,
				unitLabelLayer,
				standsLayer,
				parcelLayer,
				propertyLayer,
				matchesLayer,
				protectionObjectsLayer,
				highlightLayer,
				markerLayer,
				draftLayer,
				measureLayer
			]
		});

		/** What a feature of a unit layer is (unit outlines, search matches). */
		function unitOwner(feature: FeatureLike): OutlineOwner {
			return { kind: 'unit', cadastralId: map.standUnit(feature.get('cadastral_id')) ?? '' };
		}
		/** What a feature of a stand layer is (the stands, the highlighted stand). */
		function standOwner(feature: FeatureLike): OutlineOwner {
			const cadastralId = map.standUnit(feature.get('cadastral_id')) ?? '';
			return { kind: 'stand', cadastralId, stand: String(feature.get('stand') ?? '') };
		}
		/**
		 * The layers whose outlines points snap to while they are shown (spec 10 §4.1); never
		 * the protection layer or the measurements.
		 */
		const snapLayers: {
			layer: { getVisible(): boolean };
			source: VectorSource;
			owner: (feature: FeatureLike) => OutlineOwner;
		}[] = [
			{ layer: parcelLayer, source: parcelSource, owner: unitOwner },
			{ layer: propertyLayer, source: propertySource, owner: () => ({ kind: 'property' }) },
			{ layer: standsLayer, source: standsSource, owner: standOwner },
			{ layer: highlightLayer, source: highlightSource, owner: standOwner },
			{ layer: matchesLayer, source: matchesSource, owner: unitOwner }
		];

		/**
		 * The outlines of the shown polygons whose extent comes within `tolerance` (view units)
		 * of `coordinate`, from the sources' spatial index (spec 10 §4.2).
		 */
		function outlinesNear(coordinate: number[], tolerance: number): Outline[] {
			const [x, y] = coordinate;
			const extent = [x - tolerance, y - tolerance, x + tolerance, y + tolerance];
			return snapLayers.flatMap(({ layer, source, owner }) => {
				if (!layer.getVisible()) return [];
				return source.getFeaturesInExtent(extent).flatMap((feature) => {
					const geometry = feature.getGeometry();
					if (!(geometry instanceof Polygon || geometry instanceof MultiPolygon)) return [];
					const coordinates = geometry.getCoordinates();
					return outlinesOf(owner(feature), { type: geometry.getType(), coordinates });
				});
			});
		}

		/**
		 * Where a point placed at `coordinate` (view) snaps to: within `SNAP_PIXELS` of a shown
		 * outline's corner or edge. Null when it doesn't, when snapping is off or Alt is held.
		 */
		function snapAt(coordinate: number[], alt: boolean): Snapped | null {
			if (!map.snapping || alt) return null;
			const tolerance = SNAP_PIXELS * (view.getResolution() ?? 0);
			if (tolerance <= 0) return null;
			return snap(coordinate, outlinesNear(coordinate, tolerance), tolerance);
		}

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

		/**
		 * The protection features under `pixel`, from the loaded layer (no request); none while
		 * the layer is off. Kinds without a visible fill still have a transparent one, so a click
		 * anywhere inside a kaitseala finds it.
		 */
		function protectionAt(pixel: Pixel): ProtectionFeature[] {
			if (!map.protectionVisible) return [];
			const found: ProtectionFeature[] = [];
			created.forEachFeatureAtPixel(
				pixel,
				(feature) => {
					// The popup reads only the §5.5 properties; OpenLayers' `geometry` key is ignored.
					const properties = feature.getProperties() as ProtectionProperties;
					found.push({ type: 'Feature', geometry: null, properties });
				},
				{
					hitTolerance: 4,
					layerFilter: (layer) => layer === protectionAreasLayer || layer === protectionObjectsLayer
				}
			);
			return found;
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

		/** The measuring point under `pixel` that can be grabbed, if any. */
		function handleAt(pixel: Pixel): PointHandle | null {
			const handle = created.forEachFeatureAtPixel(
				pixel,
				(feature) => feature.get('handle') as PointHandle | undefined,
				{ hitTolerance: 4, layerFilter: (layer) => layer === measureLayer }
			);
			return handle ?? null;
		}

		/** `handle` is an end of a border area's drawn line: it slides along the outline. */
		function slidesAlong(handle: PointHandle | undefined): boolean {
			if (handle?.kind !== 'border') return false;
			const drawn = map.areas.find((area) => area.id === handle.id)?.border?.drawn;
			return handle.index === 0 || handle.index === (drawn ?? 0) - 1;
		}

		/** The pointer's last position over the map, for the cursor; null while outside. */
		let hover: Pixel | null = null;

		function cursorAt(pixel: Pixel | null): string {
			if (map.drag) return 'grabbing';
			if (pixel && handleAt(pixel)) return 'grab';
			if (map.tool === 'select') {
				return pixel && (markerAt(pixel) || standAt(pixel)) ? 'pointer' : '';
			}
			if (map.tool === 'area' && map.areaChoice) {
				const over = pixel && sideAt(created.getCoordinateFromPixel(pixel)) !== null;
				return over ? 'pointer' : '';
			}
			// No crosshair once the lines or areas are full: a click would do nothing.
			const placing =
				map.tool === 'measure'
					? map.measureStart !== null || map.canStartMeasurement
					: map.areaPoints.length > 0 || map.canStartArea;
			return placing ? 'crosshair' : '';
		}

		// Measuring points can be grabbed and moved in every tool. Added after the default
		// interactions, so it sees a press first and stops the map from panning with it.
		created.addInteraction(
			new PointerInteraction({
				handleDownEvent: (event) => {
					if ((event.originalEvent as PointerEvent).button !== 0) return false;
					const handle = handleAt(event.pixel);
					if (!handle) return false;
					dragSnap = null;
					map.startDrag(handle);
					return true;
				},
				handleDragEvent: (event) => {
					hover = event.pixel;
					if (map.tool !== 'select') pointer = event.coordinate;
					// A border area's ends slide along its outline instead (spec 10 §6.5).
					dragSnap = slidesAlong(map.drag?.handle) ? null : snapAt(event.coordinate, altKey(event));
					map.dragTo(lonLat(dragSnap?.point ?? event.coordinate), dragSnap?.on ?? []);
				},
				handleUpEvent: () => {
					dragSnap = null;
					map.endDrag(); // back where it was if the sides would cross
					return false;
				}
			})
		);

		created.on('singleclick', (event) => {
			if (map.tool === 'measure') {
				// Snapped here too: a tap comes without a pointer move before it.
				const snapped = snapAt(event.coordinate, altKey(event));
				map.addMeasurePoint(lonLat(snapped?.point ?? event.coordinate));
				return;
			}
			if (map.tool === 'area') {
				clickArea(event.coordinate, altKey(event));
				return;
			}
			// A measuring point is on top: it is there to be grabbed, not to choose a stand.
			if (handleAt(event.pixel)) return;
			const marker = markerAt(event.pixel);
			if (marker) {
				zoomToMatch?.(marker);
				return;
			}
			const feature = standAt(event.pixel);
			const protection = protectionAt(event.pixel);
			if (!feature) {
				if (protection.length === 0) closePopup();
				else {
					const land = map.kind === 'property' ? 'property' : 'unit';
					const all = map.protection?.features ?? [];
					openProtectionPopup(protectionRows(protection, land, all), event.coordinate);
				}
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
				event.coordinate,
				protectionLines(protection)
			);
		});
		created.on('pointermove', (event) => {
			if (event.dragging) return;
			hover = event.pixel;
			altHeld = altKey(event);
			if (map.tool !== 'select') {
				pointer = event.coordinate;
				drawDraft();
			}
			target.style.cursor = cursorAt(hover);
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
			const { areas, objects } = splitProtection(map.protection);
			setFeatures(protectionAreasSource, areas);
			setFeatures(protectionObjectsSource, objects);
		});
		$effect(() => {
			protectionAreasLayer.setVisible(map.protectionVisible);
			protectionObjectsLayer.setVisible(map.protectionVisible);
		});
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
		$effect(() => {
			measureSource.clear();
			const { measurements, measureStart, areas, areaPoints } = map.sketch;
			// The dragged point makes these sides cross: drawn in red.
			const crossing = map.dragBlocked ? map.drag?.handle : undefined;

			const severalLines = measurements.length > 1;
			measurements.forEach(({ id, from, to, meters }, index) => {
				const ends = [fromLonLat(from), fromLonLat(to)];
				const n = severalLines ? index + 1 : null;
				measureSource.addFeature(new Feature({ geometry: new LineString(ends), meters, n }));
				measureSource.addFeatures([
					point(ends[0], { kind: 'line', id, end: 'from' }),
					point(ends[1], { kind: 'line', id, end: 'to' })
				]);
			});
			if (measureStart) {
				measureSource.addFeature(point(fromLonLat(measureStart), { kind: 'start' }));
			}

			const severalAreas = areas.length > 1;
			areas.forEach(({ id, points, sides, squareMeters, border }, index) => {
				const corners = points.map((p) => fromLonLat(p));
				const ring = [...corners, corners[0]];
				const n = severalAreas ? index + 1 : null;
				const blocked =
					(crossing?.kind === 'area' || crossing?.kind === 'border') && crossing.id === id;
				measureSource.addFeature(
					new Feature({ geometry: new Polygon([ring]), kind: 'area', m2: squareMeters, n, blocked })
				);
				// A border area's sides hold only its drawn sides, the first ones.
				sides.forEach((meters, i) => {
					const geometry = new LineString([ring[i], ring[i + 1]]);
					measureSource.addFeature(new Feature({ geometry, kind: 'side', meters }));
				});
				// The corners along a border area's outline can't be grabbed (spec 10 §6.5).
				measureSource.addFeatures(
					border
						? corners
								.slice(0, border.drawn)
								.map((corner, i) => point(corner, { kind: 'border', id, index: i }))
						: corners.map((corner, i) => point(corner, { kind: 'area', id, index: i }))
				);
			});

			// The area being drawn: its sides so far, with their lengths, and its points. While a
			// side is chosen, the whole line with its end, which can't be grabbed.
			const choice = map.areaChoice;
			const line = choice?.points ?? areaPoints;
			const corners = line.map((p) => fromLonLat(p));
			const blocked = crossing?.kind === 'drawing';
			for (let i = 1; i < corners.length; i++) {
				const geometry = new LineString([corners[i - 1], corners[i]]);
				const meters = distanceMeters(line[i - 1], line[i]);
				measureSource.addFeature(new Feature({ geometry, meters, blocked }));
			}
			measureSource.addFeatures(
				choice
					? corners.map((corner) => new Feature({ geometry: new Point(corner), kind: 'point' }))
					: corners.map((corner, i) => point(corner, { kind: 'drawing', index: i }))
			);
		});
		// What follows the pointer changes with the tool and the points too.
		$effect(() => {
			void map.tool;
			void map.measureStart;
			void map.areaPoints;
			void map.areaChoice;
			void map.drag;
			void map.snapping;
			untrack(drawDraft);
		});
		$effect(() => {
			void map.measureUnit;
			measureLayer.changed();
			draftLayer.changed();
		});
		// The cursor changes with the tool, the points and a drag too, not only on a move.
		// After the effect above, so the points under the pointer are the new ones.
		$effect(() => {
			void map.sketch;
			target.style.cursor = cursorAt(hover);
		});
		const stopDraft = on(target, 'pointerleave', () => {
			pointer = null;
			hover = null;
			drawDraft();
		});
		// Alt pressed or let go without moving the pointer: the ring comes or goes at once.
		function onAlt(event: KeyboardEvent) {
			if (event.key !== 'Alt' || altHeld === event.altKey) return;
			altHeld = event.altKey;
			drawDraft();
		}
		const stopAltDown = on(window, 'keydown', onAlt);
		const stopAltUp = on(window, 'keyup', onAlt);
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
			stopDraft();
			stopAltDown();
			stopAltUp();
			olMap = null;
			zoomToMatch = null;
			created.setTarget(undefined);
		};
	}

	/** Alt was held down during a map event (mouse only; touch has the checkbox). */
	function altKey(event: { originalEvent: Event }): boolean {
		return (event.originalEvent as MouseEvent).altKey === true;
	}

	/** A view coordinate (Web Mercator) as `[lon, lat]`. */
	function lonLat(coordinate: number[]): LonLat {
		const [lon, lat] = toLonLat(coordinate);
		return [lon, lat];
	}

	const drawingArea = $derived(map.tool === 'area' && map.areaPoints.length > 0);

	/** Backspace in the area tool: drop the last point (while choosing a side: the line's end). */
	function undoAreaPoint() {
		refusal = null;
		map.undoAreaPoint();
	}

	/** Escape in the area tool: drop the area being drawn. */
	function cancelArea() {
		refusal = null;
		map.cancelArea();
	}

	/** "Jätka joonistamist": back to drawing from choosing a side. */
	function continueDrawing() {
		refusal = null;
		map.continueDrawing();
	}

	const BOX_BUTTON_CLASS =
		'rounded border border-stone-300 bg-white px-2 py-0.5 font-medium text-stone-700 hover:bg-stone-100';

	/** The key goes to a text field (e.g. the chat input next to the map), not to the map. */
	function typing(event: KeyboardEvent): boolean {
		const target = event.target;
		return (
			target instanceof HTMLElement &&
			(target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
		);
	}

	function onkeydown(event: KeyboardEvent) {
		if (event.key === 'Backspace') {
			if (!drawingArea || map.drag || typing(event)) return;
			event.preventDefault();
			undoAreaPoint();
			return;
		}
		if (event.key !== 'Escape') return;
		// A dragged point first (back where it was), then a line or area being drawn, then the
		// popup, the panel on the next Escape.
		if (map.drag) map.cancelDrag();
		else if (map.tool === 'measure' && map.measureStart) map.cancelMeasureStart();
		else if (drawingArea) cancelArea();
		else if (popup || protectionPopup) closePopup();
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

				<!-- Also with only the save error: it can follow "Eemalda kõik" in the select tool. -->
				{#if map.tool !== 'select' || totalMeasured > 0 || map.measurementsSaveError}
					<div
						class="flex flex-col gap-1.5 rounded-md border border-fuchsia-200 bg-fuchsia-50/60 p-1.5 text-xs"
					>
						<div class="flex items-center gap-2">
							<span class="flex-1 font-medium text-stone-800">Mõõtmine</span>
							<div
								class="flex overflow-hidden rounded border border-stone-300 bg-white"
								role="group"
								aria-label="Mõõtühik"
							>
								{#each MEASURE_UNITS as unit (unit)}
									<button
										type="button"
										onclick={() => (map.measureUnit = unit)}
										aria-pressed={map.measureUnit === unit}
										class="px-2 py-0.5 font-medium hover:bg-stone-100 aria-pressed:bg-emerald-800 aria-pressed:text-white"
									>
										{unit}
									</button>
								{/each}
							</div>
						</div>
						{#if map.sketch.measurements.length > 0}
							{@const several = map.sketch.measurements.length > 1}
							<ol class="flex flex-col" aria-label="Mõõtmised">
								{#each map.sketch.measurements as line, index (line.id)}
									<li class="flex items-center gap-2">
										{#if several}
											<span class="w-3 text-stone-500 tabular-nums">{index + 1}</span>
										{/if}
										<span class="flex-1 font-semibold text-stone-900 tabular-nums">
											{formatDistance(line.meters, map.measureUnit)}
										</span>
										<button
											type="button"
											onclick={() => map.removeMeasurement(line.id)}
											aria-label={several ? `Eemalda mõõtmine ${index + 1}` : 'Eemalda mõõtmine'}
											title="Eemalda mõõtmine"
											class="rounded px-1.5 text-stone-500 hover:bg-white hover:text-stone-800"
										>
											✕
										</button>
									</li>
								{/each}
							</ol>
						{/if}
						{#if map.sketch.areas.length > 0}
							{@const several = map.sketch.areas.length > 1}
							<ol class="flex flex-col" aria-label="Pindalad">
								{#each map.sketch.areas as area, index (area.id)}
									<li
										class="flex items-center gap-2"
										title={area.border ? `Suletud piiri mööda: ${area.border.name}` : undefined}
									>
										<span
											class="size-3 shrink-0 rounded-sm border-2 border-fuchsia-600 bg-fuchsia-200"
											aria-hidden="true"
										></span>
										{#if several}
											<span class="w-3 text-stone-500 tabular-nums">{index + 1}</span>
										{/if}
										<span class="flex-1 font-semibold text-stone-900 tabular-nums">
											{formatArea(area.squareMeters, map.measureUnit)}
										</span>
										<button
											type="button"
											onclick={() => map.removeArea(area.id)}
											aria-label={several ? `Eemalda pindala ${index + 1}` : 'Eemalda pindala'}
											title="Eemalda pindala"
											class="rounded px-1.5 text-stone-500 hover:bg-white hover:text-stone-800"
										>
											✕
										</button>
									</li>
								{/each}
							</ol>
						{/if}
						{#if map.dragBlocked}
							<p class="max-w-52 text-red-700" aria-live="polite">
								Ala küljed ei tohi ristuda. Siin lahti lastes läheb punkt tagasi.
							</p>
						{/if}
						{#if map.tool === 'measure'}
							<p class="text-stone-600" aria-live="polite">
								{#if map.measureStart}
									Klõpsa lõpp-punkti.
								{:else if map.canStartMeasurement}
									Klõpsa kaardil alguspunkti.
								{:else}
									Kõige rohkem {MAX_MEASUREMENTS} mõõtmist. Uue jaoks eemalda mõni.
								{/if}
							</p>
						{:else if map.tool === 'area' && map.areaChoice}
							{@const choice = map.areaChoice}
							<p class="max-w-52 text-stone-600" aria-live="polite">Vali, kumb pool jääb alaks.</p>
							{#if choice.options.length > 1}
								<label class="flex items-center gap-2">
									Piir:
									<select
										value={choice.chosen.key}
										onchange={(event) => map.setChoiceOutline(event.currentTarget.value)}
										class="min-w-0 flex-1 rounded border-stone-300 py-0 pr-7 pl-1.5 text-xs"
									>
										{#each choice.options as option (option.key)}
											<option value={option.key}>{option.name}</option>
										{/each}
									</select>
								</label>
							{/if}
							<div class="flex gap-1.5">
								{#each choice.chosen.sides as side, i (i)}
									<button
										type="button"
										onclick={() => map.chooseSide(i)}
										disabled={!side.valid}
										class={[BOX_BUTTON_CLASS, 'tabular-nums disabled:text-stone-400']}
									>
										Pool {i + 1} · {formatArea(side.squareMeters, map.measureUnit)}
									</button>
								{/each}
							</div>
							<div class="flex flex-wrap gap-1.5">
								<button
									type="button"
									onclick={continueDrawing}
									title="Joonista edasi, viimane punkt jääb"
									class={BOX_BUTTON_CLASS}
								>
									Jätka joonistamist
								</button>
								<button
									type="button"
									onclick={undoAreaPoint}
									title="Eemalda viimane punkt (Backspace)"
									class={BOX_BUTTON_CLASS}
								>
									Võta tagasi
								</button>
								<button
									type="button"
									onclick={cancelArea}
									title="Loobu alast (Esc)"
									class={BOX_BUTTON_CLASS}
								>
									Katkesta
								</button>
							</div>
						{:else if map.tool === 'area'}
							<p
								class={['max-w-52', refusal ? 'text-red-700' : 'text-stone-600']}
								aria-live="polite"
							>
								{#if refusal === 'sides'}
									Ala küljed ei tohi ristuda.
								{:else if refusal === 'border'}
									Joon ei tohi piiri ületada.
								{:else if map.canEndAlongOutline}
									Klõpsa järgmist punkti. Lõpeta samal piiril, et sulgeda ala piiri mööda.
								{:else if map.canCloseArea}
									Klõpsa järgmist punkti või lõpeta ala esimesel punktil.
								{:else if map.areaPoints.length > 0}
									Klõpsa järgmist punkti.
								{:else if map.canStartArea}
									Klõpsa kaardil ala esimest punkti.
								{:else}
									Kõige rohkem {MAX_AREAS} pindala. Uue jaoks eemalda mõni.
								{/if}
							</p>
							{#if drawingArea}
								<div class="flex gap-1.5">
									<button
										type="button"
										onclick={undoAreaPoint}
										title="Eemalda viimane punkt (Backspace)"
										class={BOX_BUTTON_CLASS}
									>
										Võta tagasi
									</button>
									<button
										type="button"
										onclick={cancelArea}
										title="Loobu alast (Esc)"
										class={BOX_BUTTON_CLASS}
									>
										Katkesta
									</button>
								</div>
							{/if}
						{/if}
						{#if map.tool !== 'select'}
							<label class="flex items-center gap-2" title="Alt-klahvi all hoides punkt ei haaku.">
								<input type="checkbox" bind:checked={map.snapping} class={CHECKBOX_CLASS} />
								Haaku piiridele
							</label>
						{/if}
						{#if totalMeasured > 1}
							<button
								type="button"
								onclick={() => map.clearMeasurements()}
								class="self-start rounded px-1 text-stone-600 underline hover:bg-white hover:text-stone-900"
							>
								Eemalda kõik
							</button>
						{/if}
						{#if map.measurementsSaveError}
							<p class="max-w-52 text-red-700" aria-live="polite">{map.measurementsSaveError}</p>
						{/if}
					</div>
				{/if}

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

				{#if map.kind === 'unit' || map.kind === 'property'}
					<div class="flex items-center gap-2 px-0.5">
						<label class="flex items-center gap-2 has-disabled:text-stone-400">
							<input
								type="checkbox"
								checked={map.protectionVisible}
								disabled={map.protectionStatus === 'loading' ||
									map.protectionStatus === 'empty' ||
									(map.protectionStatus === 'idle' && !map.protection)}
								onchange={(event) => map.setProtectionVisible(event.currentTarget.checked)}
								class={CHECKBOX_CLASS}
							/>
							{map.protectionStatus === 'loading' ? 'Looduskaitse (laen…)' : 'Looduskaitse'}
						</label>
						<span class="text-xs" aria-live="polite">
							{#if map.protectionStatus === 'empty'}
								<span class="text-stone-500">Lähedal pole</span>
							{:else if map.protectionStatus === 'error'}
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

				{#if map.protectionVisible && protectionLegendRows.length > 0}
					<ul
						class="flex flex-col gap-1 border-t border-stone-200 px-0.5 pt-2 text-xs"
						aria-label="Looduskaitse"
					>
						{#each protectionLegendRows as row (row.kind)}
							{@const style = row.style}
							<li class="flex items-center gap-2">
								{#if style.marker === 'square'}
									<span class="grid size-3 shrink-0 place-items-center" aria-hidden="true">
										<span class="size-2" style:background-color={style.color}></span>
									</span>
								{:else}
									<span
										class="size-3 shrink-0 rounded-sm border-2"
										style:border-color={style.color}
										style:border-style={legendBorder(style)}
										style:background-color={withAlpha(style.color, style.fill)}
										aria-hidden="true"
									></span>
								{/if}
								<span>{row.label}</span>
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

			<!-- The tools: icon buttons in the bottom-left corner, named by their label. -->
			<div
				class="absolute bottom-2 left-2 flex overflow-hidden rounded-lg border border-stone-300 bg-white/95 text-stone-700 shadow-sm"
				role="group"
				aria-label="Tööriist"
			>
				{#each TOOLS as { id, label, title } (id)}
					<button
						type="button"
						onclick={() => chooseTool(id)}
						aria-pressed={map.tool === id}
						aria-label={label}
						{title}
						class="grid size-9 place-items-center hover:bg-stone-100 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-emerald-700 aria-pressed:bg-emerald-800 aria-pressed:text-white"
					>
						<svg
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="1.8"
							stroke-linecap="round"
							stroke-linejoin="round"
							class="size-5"
							aria-hidden="true"
						>
							{#if id === 'select'}
								<path d="M5 3l5.5 16 2.4-6.6L19.5 10 5 3Z" />
							{:else if id === 'measure'}
								<path d="M3 16.5 16.5 3 21 7.5 7.5 21 3 16.5Z" />
								<path d="m7.5 12 2 2M10.5 9l2 2M13.5 6l2 2" />
							{:else}
								<path d="M5 8.5 12 4l7 5.5-2.5 9.5h-9L5 8.5Z" />
								<circle cx="5" cy="8.5" r="1.6" fill="currentColor" />
								<circle cx="12" cy="4" r="1.6" fill="currentColor" />
								<circle cx="19" cy="9.5" r="1.6" fill="currentColor" />
								<circle cx="16.5" cy="19" r="1.6" fill="currentColor" />
								<circle cx="7.5" cy="19" r="1.6" fill="currentColor" />
							{/if}
						</svg>
					</button>
				{/each}
			</div>

			<!-- The stand or protection popup: an OpenLayers overlay, at the clicked point. -->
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
							{#if popup.protection.length > 0}
								<section
									class="mt-2 border-t border-stone-100 pt-2"
									aria-labelledby="stand-protection"
								>
									<p id="stand-protection" class="font-medium text-stone-800">Looduskaitse</p>
									<ul class="text-stone-600">
										{#each popup.protection as line, index (index)}
											<li>{line}</li>
										{/each}
									</ul>
								</section>
							{/if}
						</div>

						<span
							class="absolute -bottom-1.5 left-1/2 size-3 -translate-x-1/2 rotate-45 border-r border-b border-stone-200 bg-white"
							aria-hidden="true"
						></span>
					</div>
				{:else if protectionPopup}
					<!-- The protection popup: everything protected at the clicked point. -->
					<div
						class="relative w-72 rounded-lg border border-stone-200 bg-white p-3 text-sm text-stone-700 shadow-lg"
						role="dialog"
						aria-label="Looduskaitse"
					>
						<button
							type="button"
							{@attach (button) => on(button, 'click', closePopup)}
							aria-label="Sulge"
							class="absolute top-1.5 right-1.5 rounded px-1.5 text-stone-500 hover:bg-stone-100 hover:text-stone-800"
						>
							✕
						</button>
						<p class="pr-6 font-semibold text-stone-900">Looduskaitse</p>
						<ul
							class="mt-2 flex max-h-64 flex-col gap-1.5 overflow-y-auto border-t border-stone-100 pt-2"
						>
							{#each protectionPopup as row, index (index)}
								<li>
									<p class="font-semibold text-stone-800">{row.title}</p>
									<p class="text-xs text-stone-600">{row.detail}</p>
								</li>
							{/each}
						</ul>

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
