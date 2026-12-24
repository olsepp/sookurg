<script lang="ts">
	import 'ol/ol.css';
	import { containsCoordinate, isEmpty } from 'ol/extent';
	import Feature, { type FeatureLike } from 'ol/Feature';
	import GeoJSON from 'ol/format/GeoJSON';
	import LineString from 'ol/geom/LineString';
	import MultiPolygon from 'ol/geom/MultiPolygon';
	import Point from 'ol/geom/Point';
	import Polygon, { circular } from 'ol/geom/Polygon';
	import TileLayer from 'ol/layer/Tile';
	import { defaults as defaultInteractions } from 'ol/interaction/defaults';
	import PointerInteraction from 'ol/interaction/Pointer';
	import VectorLayer from 'ol/layer/Vector';
	import OlMap from 'ol/Map';
	import { unByKey } from 'ol/Observable';
	import Overlay from 'ol/Overlay';
	import type { Pixel } from 'ol/pixel';
	import { fromLonLat, toLonLat, transformExtent } from 'ol/proj';
	import VectorSource from 'ol/source/Vector';
	import XYZ from 'ol/source/XYZ';
	import { Circle, Fill, Icon, RegularShape, Stroke, Style, Text } from 'ol/style';
	import View from 'ol/View';
	import { defaults as defaultControls } from 'ol/control/defaults';
	import { easeOut } from 'ol/easing';
	import { DEVICE_PIXEL_RATIO } from 'ol/has';
	import { tick, untrack } from 'svelte';
	import { cubicOut } from 'svelte/easing';
	import { prefersReducedMotion } from 'svelte/motion';
	import { fly, slide, type TransitionConfig } from 'svelte/transition';
	import { on } from 'svelte/events';
	import type { MapLayer, StandProperties } from '#lib/chat/types.js';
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
		makeLine,
		MAX_AREAS,
		MAX_LINE_POINTS,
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
	import {
		groupOf,
		hatchBackground,
		hatchTile,
		NOTIFICATION_ATTRIBUTION,
		NOTIFICATION_STYLES,
		notificationLegend,
		type NotificationFeature,
		type NotificationGroup,
		type NotificationProperties,
		type NotificationStyle
	} from '#lib/map/notifications.js';
	import { MAX_NOTES, noteDate, noteText, type MapNote } from '#lib/map/notes.js';
	import { mapTitle, matchMarkers, type Extent, type MatchMarker } from '#lib/map/panel.js';
	import {
		compositionFooter,
		notificationBlocks,
		notificationHeading,
		notificationLines,
		popupStoreys,
		protectionLines,
		protectionRows,
		standSummary,
		type NotificationBlock,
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
	import type { GpsTracker } from '#lib/map/gps.svelte.js';
	import type { LandLayerStatus } from '#lib/map/land-layer.svelte.js';
	import { MSG_DENIED, MSG_INSECURE, MSG_UNAVAILABLE } from '#lib/map/locate.svelte.js';
	import { KEY_STEP, type MapSplit } from '#lib/map/split.svelte.js';
	import { BORDER_ASK_METERS, borderCandidates, usable } from '#lib/map/track.js';
	import {
		MSG_TRACK_LOCKED,
		type LineTool,
		type MapState,
		type MapTool
	} from '#lib/map/state.svelte.js';
	import { pop, smoothFade, smoothSlide } from '#lib/motion.js';
	import GpsControls from './GpsControls.svelte';
	import NoteDialog from './NoteDialog.svelte';
	import SegmentedControl from './SegmentedControl.svelte';
	import Spinner from './Spinner.svelte';

	interface Props {
		map: MapState;
		/** The width beside the chat; without it the panel has its default width, no handle. */
		split?: MapSplit;
		onclose: () => void;
		/** The phone's position (the dot, "Minu asukoht"); without it the map shows none. */
		gps?: GpsTracker;
		/** An answer streams (or a chat loads): "Alusta" waits for it (spec 15 §7.4). */
		busy?: boolean;
	}

	let { map, split, onclose, gps, busy = false }: Props = $props();

	// The position (spec 15 §8). The map centres on each new fix until the user pans it.
	let following = $state(false);
	/**
	 * How to meet the first fix since the dot turned on: `'zoom'` ("Minu asukoht": centre,
	 * zoom 17 or closer), `'ifVisible'` (an opening, or the panel reopened: the map keeps its
	 * view and follows only if the dot is in it). Null once it came.
	 */
	let firstFix: 'zoom' | 'ifVisible' | null = null;
	/** Whether `'map'` wanted the position when last seen (to notice it turning on). */
	let positionWasOn = false;
	/** For greying out a fix that grew too old while no new one came. */
	let clock = $state(Date.now());

	const positionOn = $derived(gps?.wants('map') ?? false);
	/** The fix the map shows: while the dot or GPS measuring wants the position. */
	const shownFix = $derived(gps && (gps.wants('map') || gps.wants('measure')) ? gps.fix : null);
	const fixUsable = $derived(shownFix !== null && usable(shownFix, clock));

	// The panel opens: the dot again if it was on when it closed; closing lets go of it.
	$effect(() => {
		if (!gps) return;
		untrack(() => gps.mapOpened());
		return () => gps.mapClosed();
	});

	$effect(() => {
		const on = positionOn;
		untrack(() => {
			// Turned on elsewhere (an opening) or already on as the panel opens.
			if (on && !positionWasOn) firstFix ??= 'ifVisible';
			if (!on) {
				following = false;
				firstFix = null;
			}
			positionWasOn = on;
		});
	});

	$effect(() => {
		if (!shownFix) return;
		const timer = setInterval(() => (clock = Date.now()), 1000);
		return () => clearInterval(timer);
	});

	/** Set once the map exists: centre on the newest fix (and zoom in, for "Minu asukoht"). */
	let centreOnFix: ((zoomIn: boolean) => void) | null = null;

	/** A measuring tool is on (not `select` or `note`). */
	const measuring = $derived(map.tool === 'measure' || map.tool === 'path' || map.tool === 'area');

	// GPS mode wants the position while a measuring tool is on (spec 15 §6.1). The "GPS"
	// toggle also calls `want` from its tap, for the screen lock; this keeps it in step with
	// the tool.
	$effect(() => {
		const on = map.gpsMode && measuring;
		untrack(() => gps?.want('measure', on));
	});

	// While a track records, each usable fix goes to it (spec 15 §7.2); the rest are skipped,
	// and the box's amber line says why.
	$effect(() => {
		const fix = gps?.fix;
		if (!fix) return;
		untrack(() => {
			if (map.recording && usable(fix, Date.now())) map.addTrackFix(fix.point);
		});
	});

	/** Set once the map exists: "Lisa punkt", a click at the fix's point, not snapped. */
	let tapAt: ((point: LonLat) => void) | null = null;

	/** The dot on, the map centred on it and following. Call it from a tap: the screen lock may start. */
	function followPosition() {
		if (!gps) return;
		following = true;
		if (positionOn && gps.fix) {
			centreOnFix?.(false);
		} else {
			// The position effect centres on the fix there is (GPS measuring) or the next one.
			firstFix = 'zoom';
			// Not "turned on elsewhere": with a fix already there, the map's effect meets it before
			// the position effect runs, which would then hold the next fix to `'ifVisible'`.
			positionWasOn = true;
			gps.want('map', true);
		}
	}

	/** "Minu asukoht": on (centre and follow); on but not following: back to the dot; else off. */
	function toggleMyPosition() {
		if (!gps) return;
		if (!positionOn || (!following && gps.fix)) followPosition();
		else gps.want('map', false);
	}

	const myPositionTitle = $derived.by(() => {
		if (!gps) return '';
		if (!gps.secure) return MSG_INSECURE;
		if (positionOn && gps.status === 'denied') return MSG_DENIED;
		if (positionOn && gps.status === 'unavailable') return MSG_UNAVAILABLE;
		if (!positionOn) return 'Näita minu asukohta';
		return following ? 'Peida minu asukoht' : 'Too asukoht keskele';
	});

	let aside = $state<HTMLElement>();
	/** The width handle is being dragged. */
	let resizing = $state(false);

	function startResize(event: PointerEvent) {
		if (!split || event.button !== 0) return;
		event.preventDefault(); // no text selection while dragging
		(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
		resizing = true;
	}

	function moveResize(event: PointerEvent) {
		if (!resizing || !split || !aside) return;
		// The panel is the row's last column: its right edge is the row's.
		split.resizeTo(aside.getBoundingClientRect().right - event.clientX);
	}

	function endResize() {
		if (!resizing) return;
		resizing = false;
		split?.save();
	}

	/** Arrow keys on the handle: the map wider (←) or narrower (→); Shift for bigger steps. */
	function resizeKey(event: KeyboardEvent) {
		const step = event.shiftKey ? KEY_STEP * 4 : KEY_STEP;
		if (event.key === 'ArrowLeft') split?.nudge(step);
		else if (event.key === 'ArrowRight') split?.nudge(-step);
		else return;
		event.preventDefault();
	}

	// While dragging, the whole page shows the resize cursor and selects no text.
	$effect(() => {
		if (!resizing) return;
		const { style } = document.documentElement;
		style.cursor = 'col-resize';
		style.userSelect = 'none';
		return () => {
			style.cursor = '';
			style.userSelect = '';
		};
	});

	let basemap = $state<BasemapId>(DEFAULT_BASEMAP);

	/** The legend of the stands on the map: species groups by total area. */
	const legend = $derived(map.stands ? legendRows(map.stands.features) : []);
	/**
	 * A land layer's checkbox ("Metsateatised", "Looduskaitse") can't be ticked while it loads,
	 * when the land has none, or before it has loaded. After an error a tick loads again.
	 */
	function landLayerDisabled(status: LandLayerStatus, data: object | null): boolean {
		return status === 'loading' || status === 'empty' || (status === 'idle' && !data);
	}

	/** The legend of the forest notifications: one row per group present, with counts. */
	const notificationLegendRows = $derived(
		map.notifications ? notificationLegend(map.notifications.features) : []
	);
	/** The legend of the protection layer: one row per kind present. */
	const protectionLegendRows = $derived(
		map.protection ? protectionLegend(map.protection.features) : []
	);
	/** What follows "Kaart" in the header, per scope. */
	const title = $derived(mapTitle(map.kind, map.scope, map.parcel));
	/** The search matches' numbered markers, also listed in the control box. */
	const markers = $derived(matchMarkers(map.matches));

	/**
	 * The tool bar's buttons (not `MapTool`s): `line` is the distance button, which opens the
	 * menu of the two line tools and "GPS-rada" (spec 12 §5, spec 16 §5.7).
	 */
	type ToolButton = 'select' | 'line' | 'area' | 'note';

	/** The tool buttons, in order: icons, with `label` as their name and `title` as tooltip. */
	const TOOLS: { id: ToolButton; label: string; title: string; popup?: boolean }[] = [
		{ id: 'select', label: 'Vali', title: 'Vali: liiguta kaarti ja vali eraldisi' },
		{
			id: 'line',
			label: 'Mõõda kaugust',
			title: 'Mõõda kaugust: sirgjoon või murdjoon',
			popup: true
		},
		{ id: 'area', label: 'Mõõda pindala', title: 'Mõõda ala pindala' },
		{ id: 'note', label: 'Lisa märge', title: 'Lisa märge: klõpsa kaardil kohta' }
	];

	/** A row of the distance button's menu: a line tool, or "GPS-rada" (spec 16 §5.7). */
	type LineRow = LineTool | 'track';

	/** The distance button's menu rows (spec 12 §5.2); "GPS-rada" only with geolocation. */
	const lineRows = $derived.by(() => {
		const rows: { id: LineRow; name: string; hint: string; disabled?: boolean }[] = [
			{ id: 'measure', name: 'Sirgjoon', hint: 'Kahe punkti vahel' },
			{ id: 'path', name: 'Murdjoon', hint: 'Mitme punkti kaudu' }
		];
		if (gps?.supported) {
			rows.push({
				id: 'track',
				name: 'GPS-rada',
				hint: gps.secure ? 'Kõnni joon läbi' : MSG_INSECURE,
				disabled: !gps.secure
			});
		}
		return rows;
	});

	/** The multi-point line tool records the walked track, or is about to ("Rada"). */
	const trackMode = $derived(map.tool === 'path' && map.gpsMode && map.gpsTrack);
	/** The checked row, whose icon the distance button shows. */
	const lineRow = $derived<LineRow>(trackMode ? 'track' : map.lineTool);

	/** The distance button's menu is open. */
	let lineMenuOpen = $state(false);

	/**
	 * The pressed tool button: the distance button while either line tool is on or its menu
	 * is open, so the green block moves on opening. Closing without a pick moves it back.
	 */
	const toolButton = $derived<ToolButton>(
		lineMenuOpen || map.tool === 'measure' || map.tool === 'path' ? 'line' : map.tool
	);
	/** The tool bar, for finding the distance button to give it the focus back. */
	let toolBar: HTMLElement | null = null;

	function chooseTool(tool: MapTool) {
		// Clicks now place points: a stand popup would only be in the way.
		if (tool !== 'select') closePopup();
		refusal = null;
		// While a track records, the box asks first ("Rada on pooleli", spec 15 §7.4).
		map.chooseTool(tool);
	}

	/**
	 * A tool bar button: the distance button opens its menu, the others choose. Clicking the
	 * distance button again keeps the menu open (the focus back on its checked row), as a
	 * second click on a chosen tool changes nothing.
	 */
	function selectToolButton(id: ToolButton) {
		if (id === 'line') {
			void openLineMenu();
			return;
		}
		lineMenuOpen = false;
		chooseTool(id);
	}

	/** A row of the menu: that line tool, remembered; the focus back on the distance button. */
	function chooseLineRow(row: LineRow) {
		closePopup();
		refusal = null;
		if (row === 'track') chooseTrack();
		else map.chooseLineTool(row);
		closeLineMenu(true);
	}

	/**
	 * "GPS-rada" (spec 16 §5.7): track mode, the position on from this tap (for the screen
	 * lock), and the map to the dot. After a refusal the browser is asked again. Nothing
	 * while a track records.
	 */
	function chooseTrack() {
		if (!gps || !map.startTrackMode()) return;
		if (gps.status === 'denied') gps.want('measure', false);
		gps.want('measure', true);
		followPosition();
	}

	function closeLineMenu(refocus: boolean) {
		lineMenuOpen = false;
		if (refocus) toolBar?.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.focus();
	}

	/**
	 * Open the menu, the focus on the checked row. Done here, not when the menu mounts: menu
	 * reopened while it is still fading out is the same element, not a new one.
	 */
	async function openLineMenu() {
		lineMenuOpen = true;
		await tick();
		toolBar?.querySelector<HTMLElement>('[role="menu"] [aria-checked="true"]')?.focus();
	}

	/** ↑ / ↓ move between the rows; Tab closes the menu (Escape: `onkeydown`). */
	function lineMenuKey(event: KeyboardEvent & { currentTarget: HTMLElement }) {
		if (event.key === 'Tab') {
			// From the distance button, so Tab goes on to the next tool button.
			closeLineMenu(true);
			return;
		}
		if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
		event.preventDefault();
		const rows = [
			...event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitemradio"]:enabled')
		];
		const at = rows.indexOf(document.activeElement as HTMLElement);
		const step = event.key === 'ArrowDown' ? 1 : -1;
		rows[(at + step + rows.length) % rows.length]?.focus();
	}

	/**
	 * A press outside the tool bar (its buttons and the menu) closes the menu. A press on
	 * another tool button is left to its click, which closes the menu and switches the tool
	 * at once: closing on the press would move the green block back first.
	 */
	function onpointerdowncapture(event: PointerEvent) {
		if (!lineMenuOpen || !(event.target instanceof Node)) return;
		if (toolBar?.contains(event.target)) return;
		lineMenuOpen = false;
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
	/** Set once the map exists: the + / − buttons (ours, not OpenLayers' own control). */
	let zoomBy: ((delta: number) => void) | null = null;
	/** Whether the map can zoom further in or out, for disabling + / −. */
	let zoomLimits = $state({ canIn: true, canOut: true });
	const zoomButtons = $derived([
		{ delta: 1, label: 'Suurenda', enabled: zoomLimits.canIn },
		{ delta: -1, label: 'Vähenda', enabled: zoomLimits.canOut }
	]);

	/** The open stand popup: the clicked stand's properties, then its composition. */
	interface Popup {
		props: Partial<StandProperties> & { cadastral_id?: string };
		status: 'loading' | 'ready' | 'error';
		composition: StandComposition | null;
		error: string | null;
		/** The forest notifications at the clicked point, while that layer is on: one line each. */
		notifications: string[];
		/** The protection at the clicked point, while that layer is on: one line each. */
		protection: string[];
	}
	let popup = $state.raw<Popup | null>(null);
	/** The open protection popup (spec 08 §8.4): what is protected at the clicked point. */
	let protectionPopup = $state.raw<ProtectionRow[] | null>(null);
	/**
	 * The open notification popup (spec 13 §8.4): the forest notifications at the clicked
	 * point, then the protection there while that layer is on (one line each).
	 */
	let notificationPopup = $state.raw<{
		blocks: NotificationBlock[];
		protection: string[];
	} | null>(null);
	/**
	 * The note whose popup is open (spec 14 §6.2), by id; its marker is drawn larger. Null
	 * when none is.
	 */
	let notePopup = $state<number | null>(null);
	/** The note of the open note popup, as shown: where it is while it is dragged. */
	const openNote = $derived<MapNote | null>(
		notePopup === null ? null : (map.sketch.notes.find((note) => note.id === notePopup) ?? null)
	);
	/** Set once the map exists; the popup's overlay is attached to it. */
	let olMap = $state.raw<OlMap | null>(null);
	let popupOverlay: Overlay | null = null;
	let popupRequest: AbortController | null = null;

	/**
	 * Open the popup for a stand at `coordinate` and load its composition; `lines` are the
	 * notifications and protection at the point.
	 */
	function openPopup(
		props: Popup['props'],
		coordinate: number[],
		lines: Pick<Popup, 'notifications' | 'protection'>
	) {
		closePopup();
		const cadastralId = map.standUnit(props.cadastral_id);
		if (!props.stand || !cadastralId) return;

		const controller = new AbortController();
		popupRequest = controller;
		popup = { props, status: 'loading', composition: null, error: null, ...lines };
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

	/** Open the notification popup at `coordinate`. */
	function openNotificationPopup(
		blocks: NotificationBlock[],
		protection: string[],
		coordinate: number[]
	) {
		closePopup();
		notificationPopup = { blocks, protection };
		popupOverlay?.setPosition(coordinate);
	}

	/** Open the popup of the note `id`, at its marker. */
	function openNotePopup(id: number) {
		closePopup();
		const note = map.sketch.notes.find((n) => n.id === id);
		if (!note) return;
		notePopup = id;
		popupOverlay?.setOffset(NOTE_POPUP_OFFSET);
		popupOverlay?.setPosition(fromLonLat(note.point));
	}

	/** "Kustuta" in the note popup: the note goes at once, no confirmation (spec 14 §6.4). */
	function removeOpenNote() {
		if (notePopup !== null) map.removeNote(notePopup);
		closePopup();
	}

	/** "Muuda" in the note popup: it closes and the note box opens with the note's text. */
	function editOpenNote() {
		const note = openNote;
		closePopup();
		if (note) noteBox = { id: note.id, text: note.text };
	}

	/**
	 * The open note box (spec 14 §6.3): for the draft or for the note `id`, with the text it
	 * started with. Null when it is closed.
	 */
	let noteBox = $state<{ id: number | 'draft'; text: string } | null>(null);
	/** The map element, which gets the focus back when the note box closes. */
	let mapElement: HTMLElement | null = null;

	/** A note was placed: the box opens for the draft, empty (spec 14 §5.2). */
	function openDraftBox() {
		closePopup();
		noteBox = { id: 'draft', text: '' };
	}

	/** The box closes and the focus goes back to the map, `then` the note's popup opens. */
	function closeNoteBox(then: number | null = null) {
		noteBox = null;
		mapElement?.focus({ preventScroll: true });
		if (then !== null) openNotePopup(then);
	}

	/**
	 * "Salvesta" (or Ctrl/⌘+Enter): the draft becomes a note, or the note gets the new text;
	 * then its popup opens. A blank text changes nothing and the box stays (the button is
	 * disabled for it anyway).
	 */
	function saveNoteBox(text: string) {
		const box = noteBox;
		if (!box) return;
		if (box.id === 'draft') {
			if (!map.saveDraftNote(text)) return;
			closeNoteBox(map.notes[map.notes.length - 1].id);
		} else if (map.editNote(box.id, text)) {
			closeNoteBox(box.id);
		}
	}

	/** "Loobu" or Escape: a draft is dropped; a note's popup opens again, unchanged. */
	function cancelNoteBox() {
		const box = noteBox;
		if (!box) return;
		if (box.id === 'draft') {
			map.cancelDraftNote();
			closeNoteBox();
		} else {
			closeNoteBox(box.id);
		}
	}

	/**
	 * A click on the dim layer: as "Salvesta" with a text that isn't blank, so a stray click
	 * loses nothing written (spec 14 §10.1); else as "Loobu". An unchanged note's text saves
	 * nothing (`editNote`), so its popup just opens again.
	 */
	function noteBoxBackdrop(text: string) {
		if (noteText(text) !== null) saveNoteBox(text);
		else cancelNoteBox();
	}

	function closePopup() {
		popupRequest?.abort();
		popupRequest = null;
		popup = null;
		protectionPopup = null;
		notificationPopup = null;
		notePopup = null;
		popupOverlay?.setPosition(undefined);
		popupOverlay?.setOffset(POPUP_OFFSET);
	}

	/** The popups' tip, above the clicked point; a note's above its pin (spec 14 §6.2). */
	const POPUP_OFFSET = [0, -12];
	const NOTE_POPUP_OFFSET = [0, -54];

	/**
	 * Attachment: the element becomes an OpenLayers overlay centred on `point` once the map
	 * exists (the border question's markers, spec 15 §7.6). Not clickable: the map under it is.
	 */
	function pinAt(point: LonLat) {
		return (element: HTMLElement) => {
			const target = olMap;
			if (!target) return;
			const overlay = new Overlay({
				element,
				positioning: 'center-center',
				position: fromLonLat(point),
				stopEvent: false
			});
			target.addOverlay(overlay);
			return () => {
				target.removeOverlay(overlay);
			};
		};
	}

	/** Attachment: the popup element becomes an OpenLayers overlay once the map exists. */
	function attachPopup(element: HTMLElement) {
		const target = olMap;
		if (!target) return;
		const overlay = new Overlay({
			element,
			positioning: 'bottom-center',
			offset: POPUP_OFFSET,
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
	/** The note markers (spec 14 §6.1): amber, which no other layer uses. */
	const NOTE_COLOR = '#d97706';
	/**
	 * How close (px) a click must be to the first point to close an area, and to an outline's
	 * corner or edge to snap onto it (spec 10 §5.1).
	 */
	const SNAP_PIXELS = 10;
	const CHECKBOX_CLASS =
		'size-4 cursor-pointer rounded border-stone-400 text-emerald-700 transition-colors focus:ring-emerald-700 disabled:cursor-default disabled:border-stone-300';
	/** The m / ha / km switch's segments. */
	const UNIT_OPTIONS = MEASURE_UNITS.map((unit) => ({ id: unit, label: unit }));
	const FOCUS_CLASS =
		'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-emerald-700';
	/** A layer row: the checkbox's label, then its status (spinner, "Eraldisi pole"). */
	const LAYER_ROW_CLASS =
		'flex items-center gap-2 rounded-md px-1.5 py-1 transition-colors has-enabled:hover:bg-stone-100';
	const LAYER_LABEL_CLASS =
		'flex flex-1 cursor-pointer items-center gap-2 has-disabled:cursor-default has-disabled:text-stone-400';
	/** The ✕ of a list row or chip. */
	const REMOVE_CLASS = `rounded px-1.5 text-stone-400 transition-colors hover:bg-white hover:text-stone-800 ${FOCUS_CLASS}`;

	/** An EPSG:4326 extent in the view's projection. */
	function toView(extent: Extent): number[] {
		return transformExtent(extent, 'EPSG:4326', 'EPSG:3857');
	}

	/** The backend sends EPSG:4326; the view (like the basemap tiles) is Web Mercator. */
	const geojson = new GeoJSON({ dataProjection: 'EPSG:4326', featureProjection: 'EPSG:3857' });

	function setFeatures(source: VectorSource, collection: { type: 'FeatureCollection' } | null) {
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

		// Forest notifications (spec 13 §8.3), from `NOTIFICATION_STYLES`: above the stands and
		// below the unit outlines. Hatched, with an outline and no other fill, so the species
		// colours show through; the hatch also makes a click inside hit the notification. Each
		// group's pattern and style are built once, not per feature.
		const notificationStyles: Partial<Record<NotificationGroup, Style>> = {};
		function hatchPattern(spec: NotificationStyle): CanvasPattern | string {
			const tile = hatchTile(spec.hatch, DEVICE_PIXEL_RATIO);
			const canvas = document.createElement('canvas');
			canvas.width = canvas.height = tile.size;
			const context = canvas.getContext('2d');
			if (!context) return withAlpha(spec.color, 0.2);
			context.strokeStyle = spec.color;
			context.lineWidth = tile.lineWidth;
			context.lineCap = 'square';
			context.beginPath();
			for (const [x1, y1, x2, y2] of tile.segments) {
				context.moveTo(x1, y1);
				context.lineTo(x2, y2);
			}
			context.stroke();
			return context.createPattern(canvas, 'repeat') ?? withAlpha(spec.color, 0.2);
		}
		function notificationStyle(feature: FeatureLike): Style {
			const group = groupOf(feature.get('group'));
			const spec = NOTIFICATION_STYLES[group];
			return (notificationStyles[group] ??= new Style({
				fill: new Fill({ color: hatchPattern(spec) }),
				stroke: new Stroke({
					color: spec.color,
					width: spec.width,
					lineDash: spec.dash ? [...spec.dash] : undefined
				})
			}));
		}
		const notificationsSource = new VectorSource({ attributions: NOTIFICATION_ATTRIBUTION });
		const notificationsLayer = new VectorLayer({
			source: notificationsSource,
			visible: false,
			style: notificationStyle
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
		// The stronger label of an area or a line's total: white bold text on the measuring colour.
		const strongText = {
			font: '700 13px system-ui, sans-serif',
			fill: new Fill({ color: '#ffffff' }),
			backgroundFill: new Fill({ color: MEASURE_COLOR }),
			padding: [4, 7, 3, 7],
			overflow: true
		};
		// The area, at a point inside the outline (the centre of a concave area can be outside).
		const areaLabel = new Style({
			geometry: (feature) => (feature.getGeometry() as Polygon).getInteriorPoint(),
			text: new Text(strongText)
		});
		// A multi-point line's total (spec 12 §6.3), on a point: the line's highest point, or the
		// pointer while drawing. Just above it, so the point or the crosshair stays visible.
		const totalLabel = new Style({ text: new Text({ ...strongText, offsetY: -20 }) });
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
					// A finished area's side or a multi-point line's segment: the outline is the
					// area's or the line's, only the length here.
					return labelled(measureLabel, feature, formatDistance(feature.get('meters'), unit));
				case 'path':
					// A finished multi-point line: its lengths are on its segments and its end.
					return measureLine;
				case 'total':
					return labelled(totalLabel, feature, formatDistance(feature.get('meters'), unit));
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

		// The notes (spec 14 §6.1): a pin with its tip at the note's point, above everything
		// else, whatever layers are ticked. The open note's (and the draft's) a bit larger.
		const pin =
			'<svg xmlns="http://www.w3.org/2000/svg" width="28" height="38" viewBox="0 0 28 38">' +
			'<path d="M14 36.5S2.5 24.4 2.5 14a11.5 11.5 0 0 1 23 0C25.5 24.4 14 36.5 14 36.5Z" ' +
			`fill="${NOTE_COLOR}" stroke="#ffffff" stroke-width="2.5" stroke-linejoin="round"/>` +
			'<circle cx="14" cy="14" r="4.25" fill="#ffffff"/></svg>';
		function pinStyle(scale: number): Style {
			return new Style({
				image: new Icon({
					src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(pin)}`,
					anchor: [0.5, 36.5 / 38], // the tip
					scale
				})
			});
		}
		const notePin = pinStyle(1);
		const openNotePin = pinStyle(1.25);
		const noteSource = new VectorSource();
		const noteLayer = new VectorLayer({
			source: noteSource,
			style: (feature) => (feature.get('large') ? openNotePin : notePin)
		});

		// The position (spec 15 §8): the accuracy on the ground and a dot; grey when the fix
		// can't lay down a point. Not a handle: no click or drag finds it.
		const positionColors = {
			blue: { dot: '#2563eb', fill: 'rgba(37, 99, 235, 0.15)', line: 'rgba(37, 99, 235, 0.5)' },
			grey: { dot: '#a8a29e', fill: 'rgba(120, 113, 108, 0.15)', line: 'rgba(120, 113, 108, 0.5)' }
		};
		const positionStyles = Object.fromEntries(
			Object.entries(positionColors).map(([name, color]) => [
				name,
				{
					dot: new Style({
						image: new Circle({
							radius: 8,
							fill: new Fill({ color: color.dot }),
							stroke: new Stroke({ color: '#ffffff', width: 2.5 })
						})
					}),
					circle: new Style({
						fill: new Fill({ color: color.fill }),
						stroke: new Stroke({ color: color.line, width: 1 })
					})
				}
			])
		);
		const positionSource = new VectorSource();
		const positionLayer = new VectorLayer({
			// Its own canvas, not shared with the tiles (which a test can't read back).
			className: 'ol-layer position-layer',
			source: positionSource,
			style: (feature) =>
				positionStyles[feature.get('grey') ? 'grey' : 'blue'][
					feature.get('part') as 'dot' | 'circle'
				]
		});

		/** The pointer over the map (view projection); null while it is outside. */
		let pointer: number[] | null = null;
		/** Alt is held down: no snapping (spec 10 §5.4). */
		let altHeld = false;
		/** Where the dragged line end snapped to, for its ring; null when it didn't. */
		let dragSnap: Snapped | null = null;
		/** How far (view) the pointer was from the grabbed point: a pin's head, not its tip. */
		let grabOffset = [0, 0];

		/** Whether `coordinate` (view) is within `SNAP_PIXELS` of `other` on the screen. */
		function near(coordinate: number[], other: LonLat): boolean {
			const a = created.getPixelFromCoordinate(coordinate);
			const b = created.getPixelFromCoordinate(fromLonLat(other));
			if (!a || !b) return false;
			return Math.hypot(a[0] - b[0], a[1] - b[1]) <= SNAP_PIXELS;
		}

		/**
		 * A click at `coordinate` (view) is on the last point of the multi-point line being
		 * drawn: it finishes the line (with 2 points or more), and never adds a point there.
		 */
		function onLastLinePoint(coordinate: number[]): boolean {
			const last = map.linePoints.at(-1);
			return map.tool === 'path' && last !== undefined && near(coordinate, last);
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
				(map.linePoints.length > 0 || map.canStartMeasurement)
			) {
				snapped = snapAt(at, altHeld);
				const end = snapped?.point ?? at;
				const [from] = map.linePoints;
				if (from) {
					draftSource.addFeature(
						new Feature({
							geometry: new LineString([fromLonLat(from), end]),
							draft: true,
							meters: distanceMeters(from, lonLat(end))
						})
					);
				}
			} else if (
				at &&
				map.tool === 'path' &&
				(map.linePoints.length > 0 || map.canStartMeasurement)
			) {
				const points = map.linePoints;
				const last = points.at(-1);
				if (last && onLastLinePoint(at)) {
					// A click would finish the line: the ring on its last point, no dashed segment.
					draftSource.addFeature(
						new Feature({ geometry: new Point(fromLonLat(last)), kind: 'snap' })
					);
				} else {
					snapped = snapAt(at, altHeld);
					const end = snapped?.point ?? at;
					if (last) {
						const meters = distanceMeters(last, lonLat(end));
						draftSource.addFeature(
							new Feature({
								geometry: new LineString([fromLonLat(last), end]),
								draft: true,
								meters
							})
						);
						// The total so far at the pointer. With one placed point it would be the dashed
						// segment's own length again: shown once, as a straight line's.
						if (points.length > 1) {
							const total = makeLine(0, points).meters + meters;
							draftSource.addFeature(
								new Feature({ geometry: new Point(end), kind: 'total', meters: total })
							);
						}
					}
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
		 * (§6.1). `alt`: Alt was held, no snapping. `gps`: "Lisa punkt" at the fix: not
		 * snapped, asked about instead (spec 15 §7.6); no side is picked by it.
		 */
		function clickArea(coordinate: number[], alt: boolean, gps = false) {
			if (map.areaChoice) {
				if (gps) return;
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
			const snapped = gps ? null : snapAt(coordinate, alt);
			const point = gps ? lonLat(coordinate) : lonLat(snapped?.point ?? coordinate);
			const outlines = snapped && points.length > 0 ? outlinesUnder(snapped) : [];
			const result = map.addAreaPoint(point, snapped?.on ?? [], outlines, { gps });
			// Said also without a hover (touch).
			refusal = result === 'sides' || result === 'border' ? result : null;
		}

		const created = new OlMap({
			target,
			view,
			// The zoom buttons are drawn by this component, to match its other controls.
			controls: defaultControls({ zoom: false }),
			// Without this, the map's `tabindex` makes OpenLayers drag and wheel-zoom only while the
			// map has the focus, so a tap on any button would stop the dragging.
			interactions: defaultInteractions({ onFocusOnly: false }),
			layers: [
				...basemapLayers.flatMap((b) => b.layers),
				protectionAreasLayer,
				unitLabelLayer,
				standsLayer,
				notificationsLayer,
				parcelLayer,
				propertyLayer,
				matchesLayer,
				protectionObjectsLayer,
				highlightLayer,
				markerLayer,
				draftLayer,
				measureLayer,
				positionLayer,
				noteLayer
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

		/**
		 * The forest notifications under `pixel`, from the loaded layer (no request, no matching
		 * by stand number); none while the layer is off. The hatch fill makes a click anywhere
		 * inside hit them.
		 */
		function notificationsAt(pixel: Pixel): NotificationFeature[] {
			if (!map.notificationsVisible) return [];
			const found: NotificationFeature[] = [];
			created.forEachFeatureAtPixel(
				pixel,
				(feature) => {
					const properties = feature.getProperties() as NotificationProperties;
					found.push({ type: 'Feature', geometry: null, properties });
				},
				{ hitTolerance: 2, layerFilter: (layer) => layer === notificationsLayer }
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

		/** The note whose marker is under `pixel`, if any; the draft's marker is none. */
		function noteAt(pixel: Pixel): number | null {
			const id = created.forEachFeatureAtPixel(
				pixel,
				(feature) => feature.get('note') as number | undefined,
				{ hitTolerance: 2, layerFilter: (layer) => layer === noteLayer }
			);
			return id ?? null;
		}

		/** What a press at `pixel` grabs: a note's marker first (on top), then a measuring point. */
		function grabAt(pixel: Pixel): PointHandle | null {
			const note = noteAt(pixel);
			return note !== null ? { kind: 'note', id: note } : handleAt(pixel);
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
			if (pixel && grabAt(pixel)) return 'grab';
			// No crosshair once the notes are full: a click would do nothing.
			if (map.tool === 'note') return map.canAddNote ? 'crosshair' : '';
			if (map.tool === 'select') {
				return pixel && (markerAt(pixel) || standAt(pixel)) ? 'pointer' : '';
			}
			if (map.tool === 'area' && map.areaChoice) {
				const over = pixel && sideAt(created.getCoordinateFromPixel(pixel)) !== null;
				return over ? 'pointer' : '';
			}
			// No crosshair once the lines or areas are full: a click would do nothing.
			const placing =
				map.tool === 'measure' || map.tool === 'path'
					? map.linePoints.length > 0 || map.canStartMeasurement
					: map.areaPoints.length > 0 || map.canStartArea;
			return placing ? 'crosshair' : '';
		}

		// Measuring points and notes can be grabbed and moved in every tool. Added after the
		// default interactions, so it sees a press first and stops the map from panning with it.
		created.addInteraction(
			new PointerInteraction({
				handleDownEvent: (event) => {
					if ((event.originalEvent as PointerEvent).button !== 0) return false;
					const handle = grabAt(event.pixel);
					if (!handle) return false;
					dragSnap = null;
					// A pin is grabbed anywhere on it: its tip keeps its distance to the pointer.
					const note = handle.kind === 'note' && map.notes.find((n) => n.id === handle.id);
					const tip = note ? fromLonLat(note.point) : event.coordinate;
					grabOffset = [event.coordinate[0] - tip[0], event.coordinate[1] - tip[1]];
					map.startDrag(handle);
					return true;
				},
				handleDragEvent: (event) => {
					hover = event.pixel;
					if (map.tool !== 'select') pointer = event.coordinate;
					// A border area's ends slide along its outline instead (spec 10 §6.5); a note
					// isn't tied to an outline (spec 14 §6.5).
					const free = slidesAlong(map.drag?.handle) || map.drag?.handle.kind === 'note';
					const [x, y] = event.coordinate;
					const at = [x - grabOffset[0], y - grabOffset[1]];
					dragSnap = free ? null : snapAt(at, altKey(event));
					map.dragTo(lonLat(dragSnap?.point ?? at), dragSnap?.on ?? []);
				},
				handleUpEvent: () => {
					dragSnap = null;
					map.endDrag(); // back where it was if the sides would cross
					return false;
				}
			})
		);

		created.on('singleclick', (event) => {
			// A note's marker is on top, in any tool: its popup (spec 14 §6.6).
			const note = noteAt(event.pixel);
			if (note !== null) {
				openNotePopup(note);
				return;
			}
			if (map.tool === 'note') {
				// Not on a measuring point: it is there to be grabbed. Not snapped.
				if (handleAt(event.pixel)) return;
				map.placeNote(lonLat(event.coordinate));
				// Nothing is placed when the notes are full.
				if (map.draftNote) openDraftBox();
				return;
			}
			if (map.tool === 'measure' || map.tool === 'path') {
				// On the last point of a multi-point line: finish it (spec 12 §6.1).
				if (onLastLinePoint(event.coordinate)) {
					map.finishLine();
					return;
				}
				// Snapped here too: a tap comes without a pointer move before it.
				const snapped = snapAt(event.coordinate, altKey(event));
				map.addLinePoint(lonLat(snapped?.point ?? event.coordinate));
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
			// Then a stand, the notifications, protection (spec 13 §8.4).
			const feature = standAt(event.pixel);
			const notifications = notificationsAt(event.pixel);
			const protection = protectionAt(event.pixel);
			if (!feature) {
				if (notifications.length > 0) {
					openNotificationPopup(
						notificationBlocks(notifications),
						protectionLines(protection),
						event.coordinate
					);
				} else if (protection.length === 0) closePopup();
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
				{
					notifications: notificationLines(notifications),
					protection: protectionLines(protection)
				}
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

		// As OpenLayers' own zoom control: one level, to a level the view allows.
		zoomBy = (delta) => {
			const zoom = view.getZoom();
			if (zoom === undefined) return;
			if (view.getAnimating()) view.cancelAnimations();
			view.animate({
				zoom: view.getConstrainedZoom(zoom + delta),
				duration: prefersReducedMotion.current ? 0 : 250,
				easing: easeOut
			});
		};
		function updateZoomLimits() {
			const zoom = view.getZoom() ?? 0;
			// Fractional while animating or after a fit: a hair from the limit counts as there.
			zoomLimits = {
				canIn: zoom < view.getMaxZoom() - 0.01,
				canOut: zoom > view.getMinZoom() + 0.01
			};
		}
		updateZoomLimits();
		view.on('change:resolution', updateZoomLimits);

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
		$effect(() => setFeatures(notificationsSource, map.notifications));
		$effect(() => notificationsLayer.setVisible(map.notificationsVisible));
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
			const { linePoints, areaPoints } = map.sketch;
			// Hidden by their eye buttons: left off the map (the one being drawn has no id).
			const hidden = map.hidden;
			const measurements = map.sketch.measurements.filter(({ id }) => !hidden.has(id));
			const areas = map.sketch.areas.filter(({ id }) => !hidden.has(id));
			// The dragged point makes these sides cross: drawn in red.
			const crossing = map.dragBlocked ? map.drag?.handle : undefined;

			const severalLines = measurements.length > 1;
			measurements.forEach(({ id, points, segments, meters }, index) => {
				const view = points.map((p) => fromLonLat(p));
				const n = severalLines ? index + 1 : null;
				const geometry = new LineString(view);
				if (points.length === 2) {
					// A straight line: one label, its total at the middle (spec 12 §6.3).
					measureSource.addFeature(new Feature({ geometry, meters, n }));
				} else {
					// Each segment's length at its middle, the total above the line's highest point:
					// above the line, yet never away from it as a winding line's centre can be.
					measureSource.addFeature(new Feature({ geometry, kind: 'path' }));
					segments.forEach((length, i) => {
						const segment = new LineString([view[i], view[i + 1]]);
						measureSource.addFeature(
							new Feature({ geometry: segment, kind: 'side', meters: length })
						);
					});
					const top = new Point(view.reduce((high, p) => (p[1] > high[1] ? p : high)));
					measureSource.addFeature(new Feature({ geometry: top, kind: 'total', meters, n }));
				}
				measureSource.addFeatures(
					view.map((corner, i) => point(corner, { kind: 'line', id, index: i }))
				);
			});
			// The line being drawn: its segments so far, with their lengths, and its points.
			const placed = linePoints.map((p) => fromLonLat(p));
			for (let i = 1; i < placed.length; i++) {
				const geometry = new LineString([placed[i - 1], placed[i]]);
				const meters = distanceMeters(linePoints[i - 1], linePoints[i]);
				measureSource.addFeature(new Feature({ geometry, meters }));
			}
			measureSource.addFeatures(
				placed.map((corner, i) => point(corner, { kind: 'lineDrawing', index: i }))
			);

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
		$effect(() => {
			noteSource.clear();
			// The note being edited is drawn larger too.
			const open = notePopup ?? (typeof noteBox?.id === 'number' ? noteBox.id : null);
			noteSource.addFeatures(
				map.sketch.notes.map(
					({ id, point }) =>
						new Feature({ geometry: new Point(fromLonLat(point)), note: id, large: id === open })
				)
			);
			const draft = map.draftNote;
			if (draft) {
				noteSource.addFeature(new Feature({ geometry: new Point(fromLonLat(draft)), large: true }));
			}
		});
		// The note popup follows its note while it is dragged, and closes when it is gone (a
		// scope switch, a restore without it).
		$effect(() => {
			if (notePopup === null) return;
			const note = openNote;
			untrack(() => {
				if (note) popupOverlay?.setPosition(fromLonLat(note.point));
				else closePopup();
			});
		});
		// The note box closes, without saving, when its draft or note is gone: a scope switch,
		// `clear()`, another chat (spec 14 §6.3).
		$effect(() => {
			const box = noteBox;
			if (!box) return;
			const gone =
				box.id === 'draft' ? map.draftNote === null : !map.notes.some(({ id }) => id === box.id);
			if (gone) untrack(() => closeNoteBox());
		});
		// What follows the pointer changes with the tool and the points too.
		$effect(() => {
			void map.tool;
			void map.linePoints;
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

		// The position: drawn on every fix (and greyed as it ages), followed while `following`.
		$effect(() => {
			const fix = shownFix;
			const grey = !fixUsable;
			positionSource.clear();
			if (!fix) return;
			const circle = circular(fix.point, fix.accuracy, 64).transform('EPSG:4326', 'EPSG:3857');
			positionSource.addFeatures([
				new Feature({ geometry: circle, part: 'circle', grey }),
				new Feature({ geometry: new Point(fromLonLat(fix.point)), part: 'dot', grey })
			]);
		});
		// "Lisa punkt" (spec 15 §7.1): what a click at the fix would do, never snapped.
		tapAt = (point) => {
			const coordinate = fromLonLat(point);
			if (map.tool === 'area') {
				clickArea(coordinate, true, true);
				return;
			}
			if (map.tool !== 'measure' && map.tool !== 'path') return;
			// Standing still: no double point (a click there would finish the line). A track's
			// pinned point is wanted even there.
			if (!map.recording && onLastLinePoint(coordinate)) return;
			map.addLinePoint(point, { gps: true });
		};
		// The outlines a GPS start or end could go onto: the shown ones, as clicks snap to.
		map.setBorderFinder((point) => {
			const tolerance = BORDER_ASK_METERS / Math.cos((point[1] * Math.PI) / 180);
			return borderCandidates(point, outlinesNear(fromLonLat(point), tolerance));
		});
		centreOnFix = (zoomIn) => {
			const fix = untrack(() => gps?.fix);
			if (!fix) return;
			const zoom = view.getZoom() ?? 0;
			if (view.getAnimating()) view.cancelAnimations();
			view.animate({
				center: fromLonLat(fix.point),
				...(zoomIn && zoom < 17 ? { zoom: 17 } : {}),
				duration: 300
			});
		};
		$effect(() => {
			const fix = shownFix;
			if (!fix || !positionOn) return;
			untrack(() => {
				if (firstFix === 'zoom') {
					following = true;
					centreOnFix?.(true);
				} else if (firstFix === 'ifVisible') {
					const extent = view.calculateExtent(created.getSize());
					following = containsCoordinate(extent, fromLonLat(fix.point));
				} else if (following) {
					centreOnFix?.(false);
				}
				firstFix = null;
			});
		});
		// Panning by hand stops following (zooming doesn't). No return value: `false` from an
		// OpenLayers listener would stop the drag reaching the handles.
		const stopFollowing = created.on('pointerdrag', () => {
			following = false;
		});

		olMap = created;
		mapElement = target;
		return () => {
			// The map panel closes: so does the note box, and its draft is dropped.
			if (untrack(() => map.draftNote)) map.cancelDraftNote();
			mapElement = null;
			stopDraft();
			stopAltDown();
			stopAltUp();
			olMap = null;
			centreOnFix = null;
			tapAt = null;
			map.setBorderFinder(null);
			unByKey(stopFollowing);
			zoomToMatch = null;
			zoomBy = null;
			view.un('change:resolution', updateZoomLimits);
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
	/** A line is being drawn, by either line tool. */
	const drawingLine = $derived(
		(map.tool === 'measure' || map.tool === 'path') && map.linePoints.length > 0
	);
	/** The total of the multi-point line being drawn, its placed points only (spec 12 §6.4). */
	const drawnLength = $derived(makeLine(0, map.sketch.linePoints).meters);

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

	/** "Jätka": back to drawing from choosing a side. */
	function continueDrawing() {
		refusal = null;
		map.continueDrawing();
	}

	/** "Katkesta" of a recording track asks "Loobu rajast?" in its place (spec 16 §5.9). */
	let discardAsked = $state(false);
	let cancelButton = $state<HTMLElement | null>(null);

	/** "Katkesta" of a line: a tapped line is dropped at once, a track only once confirmed. */
	function cancelLine() {
		if (!map.recording) {
			map.cancelLine();
			return;
		}
		// One question at a time: another one still open is answered "Tagasi".
		map.keepTrack();
		if (map.borderQuestion?.at === 'end') map.closeBorderQuestion();
		discardAsked = true;
	}

	/** "Tagasi" (or Escape) of "Loobu rajast?": the track goes on, the focus back on "Katkesta". */
	async function keepRecording() {
		discardAsked = false;
		await tick();
		cancelButton?.focus();
	}

	// "Loobu rajast?" closes by itself when the track ends, or when another question opens.
	$effect(() => {
		if (!map.recording || map.toolSwitch || map.borderQuestion?.at === 'end') discardAsked = false;
	});

	/** How long "Salvestatud: 386 m" shows after a track is finished (spec 16 §5.9). */
	const SAVED_MS = 4000;
	/** The line a track has just become, for `SAVED_MS`. */
	let savedTrackId = $state<number | null>(null);
	/** Undefined once the line is removed or the map switches. */
	const savedTrack = $derived(map.measurements.find((line) => line.id === savedTrackId));
	/** The newest line's ID when the track started: a newer one at its end is the track. */
	let newestBefore: number | null = null;

	// Whichever way the track ended: "Lõpeta", Enter, the end question or the tool switch.
	$effect(() => {
		const recording = map.recording;
		untrack(() => {
			const newest = map.measurements.at(-1)?.id ?? -1;
			if (recording) {
				newestBefore = newest;
				savedTrackId = null;
			} else if (newestBefore !== null) {
				if (newest > newestBefore) savedTrackId = newest;
				newestBefore = null;
			}
		});
	});

	$effect(() => {
		if (savedTrackId === null) return;
		const timer = setTimeout(() => (savedTrackId = null), SAVED_MS);
		return () => clearTimeout(timer);
	});

	const BOX_BUTTON_CLASS = `rounded-md bg-white px-2 py-0.5 font-medium text-stone-700 shadow-xs ring-1 ring-stone-300 transition-colors ring-inset hover:bg-stone-50 hover:text-stone-900 ${FOCUS_CLASS}`;

	/** The key goes to a text field (e.g. the chat input next to the map), not to the map. */
	function typing(event: KeyboardEvent): boolean {
		const target = event.target;
		return (
			target instanceof HTMLElement &&
			(target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
		);
	}

	/** The key goes to a button, link or menu row, which acts on Enter itself. */
	function onControl(event: KeyboardEvent): boolean {
		const target = event.target;
		return (
			target instanceof Element &&
			target.closest('button, a[href], [role="button"], [role^="menuitem"]') !== null
		);
	}

	function onkeydown(event: KeyboardEvent) {
		if (noteBox) {
			// The note box first: Escape cancels it; no other key reaches the map meanwhile.
			if (event.key === 'Escape') {
				event.preventDefault(); // not the history drawer behind it too
				cancelNoteBox();
			}
			return;
		}
		if (event.key === 'Backspace') {
			if (map.drag || typing(event)) return;
			if (map.tool === 'path' && drawingLine) {
				event.preventDefault();
				map.undoLinePoint();
			} else if (drawingArea) {
				event.preventDefault();
				undoAreaPoint();
			}
			return;
		}
		if (event.key === 'Enter') {
			// Finishes a multi-point line (spec 12 §6.2); not Enter on "Katkesta" or in the chat.
			if (map.tool !== 'path' || !drawingLine || map.drag) return;
			if (typing(event) || onControl(event)) return;
			event.preventDefault();
			map.finishLine();
			return;
		}
		if (event.key !== 'Escape') return;
		// (After the note box, above.) An open tool menu first, then a dragged point (back where it was), then the
		// border question, then a line or area being drawn, then the popup, the panel on the next Escape.
		if (lineMenuOpen) closeLineMenu(true);
		else if (map.drag) map.cancelDrag();
		// The tool switch question, or "Loobu rajast?": as "Tagasi".
		else if (map.toolSwitch) map.keepTrack();
		else if (discardAsked) void keepRecording();
		// The border question: as "Tagasi" (a start one as "Jäta siia").
		else if (map.borderQuestion) map.closeBorderQuestion();
		// A recording track is dropped only with "Katkesta": a stray key mustn't lose a walk.
		else if (drawingLine && !map.recording) map.cancelLine();
		else if (drawingArea) cancelArea();
		else if (popup || protectionPopup || notificationPopup || notePopup !== null) closePopup();
		// Locked to the map while a track records (spec 15 §7.4).
		else if (!map.recording) onclose();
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

<svelte:window {onkeydown} {onpointerdowncapture} />

<!-- The distance menu's icons: a ruler (straight line), a zigzag through dots (multi-point),
     a dashed walk to a location arrow ("GPS-rada"). -->
{#snippet lineIcon(row: LineRow)}
	{#if row === 'measure'}
		<path d="M3 16.5 16.5 3 21 7.5 7.5 21 3 16.5Z" />
		<path d="m7.5 12 2 2M10.5 9l2 2M13.5 6l2 2" />
	{:else if row === 'track'}
		<path d="M4 20c2-5 6-2 8-6s3-6 6-7" stroke-dasharray="2.5 2.5" />
		<path d="M15 3l6 2.5-2.5 6-1-3.5-2.5-5Z" fill="currentColor" />
	{:else}
		<path d="M3.5 18 9 8l6 8 5.5-10" />
		<circle cx="3.5" cy="18" r="1.6" fill="currentColor" />
		<circle cx="9" cy="8" r="1.6" fill="currentColor" />
		<circle cx="15" cy="16" r="1.6" fill="currentColor" />
		<circle cx="20.5" cy="6" r="1.6" fill="currentColor" />
	{/if}
{/snippet}

<!-- A finished track, for a few seconds (spec 16 §5.9). -->
{#snippet savedText(meters: number)}
	<span class="font-semibold text-emerald-800">
		Salvestatud: <span class="tabular-nums">{formatDistance(meters, map.measureUnit)}</span>
	</span>
{/snippet}

{#snippet savedLine(meters: number)}
	<p aria-live="polite">{@render savedText(meters)}</p>
{/snippet}

<!-- An eye that hides measurements on the map: pressed (crossed out) while they are hidden.
     `label` names it for screen readers, the same either way; `title` says what a click does. -->
{#snippet eyeButton(hidden: boolean, label: string, title: string, onclick: () => void)}
	<button
		type="button"
		{onclick}
		aria-pressed={hidden}
		aria-label={label}
		{title}
		class={`grid size-6 shrink-0 place-items-center rounded-md text-stone-400 transition-colors hover:bg-white hover:text-stone-800 aria-pressed:text-fuchsia-700 ${FOCUS_CLASS}`}
	>
		<svg
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="1.8"
			stroke-linecap="round"
			stroke-linejoin="round"
			class="size-4"
			aria-hidden="true"
		>
			<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
			<circle cx="12" cy="12" r="2.75" />
			{#if hidden}
				<path d="M4 4l16 16" />
			{/if}
		</svg>
	</button>
{/snippet}

<!-- The width handle, side by side only: drag it, or ← / → when focused; a double click goes
     back to the default width. A column of no width just before the panel, so the grip sits
     on the line between chat and map (the panel itself clips what sticks out of it). -->
{#if split}
	<div class="relative z-10 hidden w-0 shrink-0 lg:block">
		<!-- A focusable separator with a value is an interactive widget (WAI-ARIA "separator"),
		     which these checks don't know. -->
		<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
		<div
			role="separator"
			aria-orientation="vertical"
			aria-label="Kaardi laius"
			aria-valuemin={0}
			aria-valuemax={100}
			aria-valuenow={split.percent ?? undefined}
			tabindex="0"
			title="Lohista, et muuta kaardi laiust. Topeltklõps taastab vaikimisi laiuse."
			onpointerdown={startResize}
			onpointermove={moveResize}
			onpointerup={endResize}
			onpointercancel={endResize}
			ondblclick={() => split?.reset()}
			onkeydown={resizeKey}
			class="peer absolute inset-y-0 -left-1.5 w-3 cursor-col-resize touch-none outline-none"
		></div>
		<!-- The line lights up and the grip turns green while hovered, focused or dragged. -->
		<span
			class={[
				'pointer-events-none absolute inset-y-0 left-0 w-0.5 -translate-x-1/2 transition-colors peer-hover:bg-emerald-600 peer-focus-visible:bg-emerald-700',
				resizing && 'bg-emerald-700'
			]}
			aria-hidden="true"
		></span>
		<span
			class={[
				'pointer-events-none absolute top-1/2 left-0 h-10 w-1.5 -translate-1/2 rounded-full ring-2 ring-white transition-colors peer-hover:bg-emerald-600 peer-focus-visible:bg-emerald-700',
				resizing ? 'bg-emerald-700' : 'bg-stone-400'
			]}
			aria-hidden="true"
		></span>
	</div>
{/if}

<!-- `global`: the panel is shown by an {#if} in the parent, not in this component. -->
<aside
	bind:this={aside}
	transition:panelTransition|global
	class="fixed inset-0 z-20 bg-white lg:relative lg:inset-auto lg:z-auto lg:w-[var(--map-width,min(56rem,55%))] lg:shrink-0 lg:overflow-hidden lg:border-l lg:border-stone-200"
	style:--map-width={split?.width != null ? `${split.width}px` : undefined}
	aria-labelledby="map-panel-title"
>
	<!-- At its final width from the start, pinned to the right edge while the panel opens.
	     The dragged width, else the default; `cqw`: 55% of the chat row (the container in
	     ChatPanel), not of the window, which also holds the history sidebar. -->
	<div
		class="flex h-full flex-col lg:absolute lg:inset-y-0 lg:right-0 lg:w-[var(--map-width,min(56rem,55cqw))]"
	>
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
				disabled={map.recording}
				aria-label="Sulge kaart"
				title={map.recording ? MSG_TRACK_LOCKED : 'Sulge kaart'}
				class="grid size-9 shrink-0 place-items-center rounded-lg text-stone-500 hover:bg-stone-200/70 hover:text-stone-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 disabled:cursor-not-allowed disabled:text-stone-300 disabled:hover:bg-transparent"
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

		{#if map.recording}
			<!-- Why the chat and the ✕ are disabled (spec 15 §7.4): red while recording, amber
			     with ⏸ while paused (spec 16 §5.9). -->
			<p
				transition:smoothSlide
				class={[
					'flex shrink-0 items-center gap-2 border-b px-4 py-1.5 text-sm transition-colors',
					map.paused
						? 'border-amber-300 bg-amber-50 text-amber-900'
						: 'border-red-200 bg-red-50 text-red-900'
				]}
				role="status"
				data-testid="track-banner"
			>
				{#if map.paused}
					<svg viewBox="0 0 10 10" fill="currentColor" class="size-2.5 shrink-0" aria-hidden="true">
						<path d="M1 0h3v10H1zM6 0h3v10H6z" />
					</svg>
				{:else}
					<span class="relative flex size-2.5 shrink-0" aria-hidden="true">
						<span
							class="absolute inset-0 rounded-full bg-red-500 opacity-75 motion-safe:animate-ping"
						></span>
						<span class="relative size-2.5 rounded-full bg-red-600"></span>
					</span>
				{/if}
				<span>
					<span class="font-semibold">{map.paused ? 'Rada on peatatud' : 'Rada salvestub'}</span>
					· <span class="tabular-nums">{formatDistance(drawnLength, map.measureUnit)}</span>
				</span>
			</p>
		{/if}

		<div class="relative min-h-0 flex-1">
			<!-- `tabindex="-1"`: it gets the focus back when the note box closes (and then takes
			     OpenLayers' arrow keys); it isn't a Tab stop. -->
			<div
				{@attach createMap}
				class="map h-full w-full outline-none"
				role="region"
				aria-label="Kaart"
				tabindex="-1"
			></div>

			<!-- A fixed width, so the box doesn't jump as its content changes. -->
			<div
				class="absolute top-2 left-2 flex w-60 max-w-[calc(100%-4.5rem)] flex-col gap-2.5 rounded-xl bg-white/90 p-2 text-sm text-stone-700 shadow-lg ring-1 shadow-stone-900/10 ring-stone-900/10 backdrop-blur-sm"
			>
				<SegmentedControl
					label="Aluskaart"
					options={BASEMAPS}
					value={basemap}
					onselect={(id) => (basemap = id)}
				/>

				<!-- Also with only the save error: it can follow "Eemalda kõik" in the select tool. -->
				{#if map.tool !== 'select' || totalMeasured > 0 || map.measurementsSaveError}
					<div
						transition:smoothSlide
						class="flex flex-col gap-1.5 rounded-lg bg-fuchsia-50/70 p-2 text-xs ring-1 ring-fuchsia-200/80 ring-inset"
					>
						<div class="flex items-center gap-1.5">
							<span class="font-semibold text-stone-800">Mõõtmine</span>
							<!-- All at once, like "Eemalda kõik": only with several. -->
							{#if totalMeasured > 1}
								{@const all = map.allHidden}
								{@render eyeButton(
									all,
									'Peida kõik mõõtmised kaardil',
									all ? 'Näita kõiki mõõtmisi kaardil' : 'Peida kõik mõõtmised kaardil',
									() => map.setAllHidden(!all)
								)}
							{/if}
							<span class="flex-1"></span>
							<SegmentedControl
								label="Mõõtühik"
								size="sm"
								options={UNIT_OPTIONS}
								value={map.measureUnit}
								onselect={(unit) => (map.measureUnit = unit)}
							/>
						</div>
						{#if map.sketch.measurements.length > 0}
							{@const several = map.sketch.measurements.length > 1}
							<ol class="flex flex-col" aria-label="Mõõtmised">
								{#each map.sketch.measurements as line, index (line.id)}
									{@const hidden = map.hidden.has(line.id)}
									{@const name = several ? `mõõtmine ${index + 1}` : 'mõõtmine'}
									<li
										transition:smoothSlide
										class="flex items-center gap-1"
										title={line.points.length > 2
											? `Murdjoon, ${line.segments.length} lõiku`
											: undefined}
									>
										<span
											class={[
												'flex flex-1 items-center gap-2 transition-opacity',
												hidden && 'opacity-50'
											]}
										>
											{#if several}
												<span class="w-3 text-stone-500 tabular-nums">{index + 1}</span>
											{/if}
											<span class="font-semibold text-stone-900 tabular-nums">
												{formatDistance(line.meters, map.measureUnit)}
											</span>
										</span>
										{@render eyeButton(
											hidden,
											`Peida ${name} kaardil`,
											hidden ? 'Näita kaardil' : 'Peida kaardil',
											() => map.toggleHidden(line.id)
										)}
										<button
											type="button"
											onclick={() => map.removeMeasurement(line.id)}
											aria-label={several ? `Eemalda mõõtmine ${index + 1}` : 'Eemalda mõõtmine'}
											title="Eemalda mõõtmine"
											class={REMOVE_CLASS}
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
									{@const hidden = map.hidden.has(area.id)}
									{@const name = several ? `pindala ${index + 1}` : 'pindala'}
									<li
										transition:smoothSlide
										class="flex items-center gap-1"
										title={area.border ? `Suletud piiri mööda: ${area.border.name}` : undefined}
									>
										<span
											class={[
												'flex flex-1 items-center gap-2 transition-opacity',
												hidden && 'opacity-50'
											]}
										>
											<span
												class="size-3 shrink-0 rounded-sm border-2 border-fuchsia-600 bg-fuchsia-200"
												aria-hidden="true"
											></span>
											{#if several}
												<span class="w-3 text-stone-500 tabular-nums">{index + 1}</span>
											{/if}
											<span class="font-semibold text-stone-900 tabular-nums">
												{formatArea(area.squareMeters, map.measureUnit)}
											</span>
										</span>
										{@render eyeButton(
											hidden,
											`Peida ${name} kaardil`,
											hidden ? 'Näita kaardil' : 'Peida kaardil',
											() => map.toggleHidden(area.id)
										)}
										<button
											type="button"
											onclick={() => map.removeArea(area.id)}
											aria-label={several ? `Eemalda pindala ${index + 1}` : 'Eemalda pindala'}
											title="Eemalda pindala"
											class={REMOVE_CLASS}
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
						{#if savedTrack && map.tool !== 'path'}
							<!-- "Lõpeta rada" switched the tool, which has its own hint. -->
							{@render savedLine(savedTrack.meters)}
						{/if}
						{#if map.tool === 'measure'}
							<p class="text-stone-600" aria-live="polite">
								{#if map.linePoints.length > 0}
									Klõpsa lõpp-punkti.
								{:else if map.canStartMeasurement}
									Klõpsa kaardil alguspunkti.
								{:else}
									Kõige rohkem {MAX_MEASUREMENTS} mõõtmist. Uue jaoks eemalda mõni.
								{/if}
							</p>
						{:else if map.tool === 'path'}
							{@const count = map.linePoints.length}
							<p class="max-w-52 text-stone-600" aria-live="polite">
								{#if savedTrack && !drawingLine}
									{@render savedText(savedTrack.meters)}
								{:else if !map.recording && count >= MAX_LINE_POINTS}
									Kõige rohkem {MAX_LINE_POINTS} punkti. Lõpeta joon.
								{:else if trackMode && !map.recording && (count > 0 || map.canStartMeasurement)}
									Rada pole alustatud. Vajuta „Alusta“ ja kõnni.
								{:else if count >= 2}
									Klõpsa järgmist punkti. Lõpeta viimasel punktil või Enteriga.
								{:else if count === 1}
									Klõpsa järgmist punkti.
								{:else if map.canStartMeasurement}
									Klõpsa kaardil joone esimest punkti.
								{:else}
									Kõige rohkem {MAX_MEASUREMENTS} mõõtmist. Uue jaoks eemalda mõni.
								{/if}
							</p>
							<!-- A track whose points were all taken back still has its ways out. -->
							{#if drawingLine || map.recording}
								<p class="text-stone-600">
									Kokku:
									<span class="font-semibold text-stone-900 tabular-nums">
										{formatDistance(drawnLength, map.measureUnit)}
									</span>
								</p>
								{#if discardAsked && map.recording}
									<div
										class="flex flex-col gap-1 rounded-md bg-white p-1.5 ring-1 ring-red-200 ring-inset"
										role="group"
										aria-labelledby="discard-question"
									>
										<p id="discard-question" class="font-semibold text-stone-900">
											Loobu rajast?
											<span class="tabular-nums"
												>{formatDistance(drawnLength, map.measureUnit)}</span
											>
											läheb kaotsi.
										</p>
										<div class="flex flex-wrap gap-1.5">
											<button
												type="button"
												onclick={() => map.cancelLine()}
												class={[BOX_BUTTON_CLASS, 'text-red-700!']}
											>
												Loobu
											</button>
											<!-- The safe answer has the focus. -->
											<button
												type="button"
												{@attach (button) => button.focus()}
												onclick={keepRecording}
												title="Jätka rada (Esc)"
												class={BOX_BUTTON_CLASS}
											>
												Tagasi
											</button>
										</div>
									</div>
								{:else}
									<div class="flex flex-wrap gap-1.5">
										<button
											type="button"
											onclick={() => map.finishLine()}
											disabled={!map.canFinishLine}
											title="Lõpeta joon (Enter)"
											class={[BOX_BUTTON_CLASS, 'disabled:text-stone-400 disabled:hover:bg-white']}
										>
											Lõpeta
										</button>
										<button
											type="button"
											onclick={() => map.undoLinePoint()}
											title="Eemalda viimane punkt (Backspace)"
											class={BOX_BUTTON_CLASS}
										>
											Võta tagasi
										</button>
										<button
											type="button"
											bind:this={cancelButton}
											onclick={cancelLine}
											title={map.recording ? 'Loobu rajast' : 'Loobu joonest (Esc)'}
											class={BOX_BUTTON_CLASS}
										>
											Katkesta
										</button>
									</div>
								{/if}
							{/if}
						{:else if map.tool === 'area' && map.areaChoice}
							{@const choice = map.areaChoice}
							<p class="max-w-52 text-stone-600" aria-live="polite">Vali, kumb pool jääb alaks.</p>
							{#if choice.options.length > 1}
								<label class="flex items-center gap-2">
									Piir:
									<select
										value={choice.chosen.key}
										onchange={(event) => map.setChoiceOutline(event.currentTarget.value)}
										class="min-w-0 flex-1 rounded-md border-stone-300 py-0 pr-7 pl-1.5 text-xs focus:border-emerald-700 focus:ring-emerald-700"
									>
										{#each choice.options as option (option.key)}
											<option value={option.key}>{option.name}</option>
										{/each}
									</select>
								</label>
							{/if}
							<div class="flex flex-wrap gap-1.5">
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
									Jätka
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
						{:else if map.tool === 'note'}
							<p class="max-w-52 text-stone-600" aria-live="polite">
								{#if map.canAddNote}
									Klõpsa kaardil kohta, kuhu märge lisada.
								{:else}
									Kõige rohkem {MAX_NOTES} märget. Uue jaoks kustuta mõni.
								{/if}
							</p>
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
						<!-- A note isn't tied to an outline (spec 14 §2). -->
						{#if map.tool !== 'select' && map.tool !== 'note'}
							<label class="flex items-center gap-2" title="Alt-klahvi all hoides punkt ei haaku.">
								<input type="checkbox" bind:checked={map.snapping} class={CHECKBOX_CLASS} />
								Haaku piiridele
							</label>
						{/if}
						{#if map.toolSwitch && map.recording}
							<div
								class="flex flex-col gap-1 rounded-md bg-white p-1.5 ring-1 ring-red-200 ring-inset"
								role="group"
								aria-labelledby="tool-switch-question"
							>
								<p
									id="tool-switch-question"
									class="font-semibold text-stone-900"
									aria-live="polite"
								>
									Rada on pooleli. Lõpeta see enne?
								</p>
								<div class="flex flex-wrap gap-1.5">
									<button
										type="button"
										onclick={() => map.finishTrackAndSwitch()}
										disabled={!map.canFinishLine}
										title={map.canFinishLine ? undefined : 'Rajal on alles üks punkt.'}
										class={[BOX_BUTTON_CLASS, 'disabled:text-stone-400 disabled:hover:bg-white']}
									>
										Lõpeta rada
									</button>
									<button
										type="button"
										onclick={() => map.cancelTrackAndSwitch()}
										class={BOX_BUTTON_CLASS}
									>
										Katkesta rada
									</button>
									<button type="button" onclick={() => map.keepTrack()} class={BOX_BUTTON_CLASS}>
										Tagasi
									</button>
								</div>
							</div>
						{/if}
						{#if gps && measuring}
							<GpsControls
								{gps}
								{map}
								{busy}
								ontap={(point) => tapAt?.(point)}
								onstart={followPosition}
								onanswer={(result) => {
									refusal = result === 'sides' || result === 'border' ? result : null;
								}}
							/>
						{/if}
						{#if totalMeasured > 1}
							<button
								type="button"
								onclick={() => map.clearMeasurements()}
								class={`self-start rounded px-1 text-stone-600 underline transition-colors hover:bg-white hover:text-stone-900 ${FOCUS_CLASS}`}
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
									class={`flex w-full items-center gap-2 rounded-md px-1 py-1 text-left transition-colors hover:bg-stone-100 ${FOCUS_CLASS}`}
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
					<div class="-mx-0.5 flex flex-col">
						<p
							class="px-1.5 pb-0.5 text-[0.6875rem] font-semibold tracking-wide text-stone-500 uppercase"
						>
							Kihid
						</p>
						{#if ofProperty}
							<div class={LAYER_ROW_CLASS}>
								<label class={LAYER_LABEL_CLASS}>
									<input
										type="checkbox"
										bind:checked={map.propertyVisible}
										disabled={!map.property}
										class={CHECKBOX_CLASS}
									/>
									Kinnistu
								</label>
							</div>
						{/if}
						{#if map.kind !== null}
							<div class={LAYER_ROW_CLASS}>
								<label class={LAYER_LABEL_CLASS}>
									<input
										type="checkbox"
										bind:checked={map.unitsVisible}
										disabled={!map.parcel}
										class={CHECKBOX_CLASS}
									/>
									{ofProperty ? 'Katastriüksused' : 'Katastriüksus'}
								</label>
							</div>
						{/if}
						<div class={LAYER_ROW_CLASS}>
							<label class={LAYER_LABEL_CLASS}>
								<input
									type="checkbox"
									checked={map.standsVisible}
									disabled={!map.canLoadStands || map.standsStatus === 'empty'}
									onchange={(event) => map.setStandsVisible(event.currentTarget.checked)}
									class={CHECKBOX_CLASS}
								/>
								Eraldised
							</label>
							<span class="text-xs" aria-live="polite">
								{#if map.standsStatus === 'loading'}
									<span in:smoothFade class="flex"><Spinner label="Laen eraldisi…" /></span>
								{:else if map.standsStatus === 'empty'}
									<span in:smoothFade class="text-stone-500">Eraldisi pole</span>
								{:else if map.standsStatus === 'error'}
									<span in:smoothFade class="text-red-700">Laadimine ebaõnnestus</span>
								{/if}
							</span>
						</div>
						{#if map.kind === 'unit' || map.kind === 'property'}
							<div class={LAYER_ROW_CLASS}>
								<label class={LAYER_LABEL_CLASS}>
									<input
										type="checkbox"
										checked={map.notificationsVisible}
										disabled={landLayerDisabled(map.notificationsStatus, map.notifications)}
										onchange={(event) => map.setNotificationsVisible(event.currentTarget.checked)}
										class={CHECKBOX_CLASS}
									/>
									Metsateatised
								</label>
								<span class="text-xs" aria-live="polite">
									{#if map.notificationsStatus === 'loading'}
										<span in:smoothFade class="flex"><Spinner label="Laen metsateatisi…" /></span>
									{:else if map.notificationsStatus === 'empty'}
										<span in:smoothFade class="text-stone-500">Kehtivaid pole</span>
									{:else if map.notificationsStatus === 'error'}
										<span in:smoothFade class="text-red-700">Laadimine ebaõnnestus</span>
									{/if}
								</span>
							</div>
							<div class={LAYER_ROW_CLASS}>
								<label class={LAYER_LABEL_CLASS}>
									<input
										type="checkbox"
										checked={map.protectionVisible}
										disabled={landLayerDisabled(map.protectionStatus, map.protection)}
										onchange={(event) => map.setProtectionVisible(event.currentTarget.checked)}
										class={CHECKBOX_CLASS}
									/>
									Looduskaitse
								</label>
								<span class="text-xs" aria-live="polite">
									{#if map.protectionStatus === 'loading'}
										<span in:smoothFade class="flex"><Spinner label="Laen looduskaitset…" /></span>
									{:else if map.protectionStatus === 'empty'}
										<span in:smoothFade class="text-stone-500">Lähedal pole</span>
									{:else if map.protectionStatus === 'error'}
										<span in:smoothFade class="text-red-700">Laadimine ebaõnnestus</span>
									{/if}
								</span>
							</div>
						{/if}
					</div>
				{/if}

				{#if map.standsVisible && legend.length > 0}
					<ul
						transition:smoothSlide
						class="flex flex-col gap-1 border-t border-stone-200 px-1 pt-2 text-xs"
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

				{#if map.notificationsVisible && notificationLegendRows.length > 0}
					<ul
						transition:smoothSlide
						class="flex flex-col gap-1 border-t border-stone-200 px-1 pt-2 text-xs"
						aria-label="Metsateatised"
					>
						{#each notificationLegendRows as row (row.group)}
							<li class="flex items-center gap-2">
								<span
									class="size-4 shrink-0 rounded-sm border-2 bg-white"
									style:border-color={row.style.color}
									style:border-style={legendBorder(row.style)}
									style:background-image={hatchBackground(row.style)}
									aria-hidden="true"
								></span>
								<span class="flex-1">{row.label}</span>
								<span class="text-stone-500 tabular-nums">{row.count} · {row.area}</span>
							</li>
						{/each}
					</ul>
				{/if}

				{#if map.protectionVisible && protectionLegendRows.length > 0}
					<ul
						transition:smoothSlide
						class="flex flex-col gap-1 border-t border-stone-200 px-1 pt-2 text-xs"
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
					<div
						transition:smoothSlide
						class="flex items-center gap-2 border-t border-stone-200 px-1 pt-2 text-xs"
					>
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
							class={`${REMOVE_CLASS} hover:bg-stone-100`}
						>
							✕
						</button>
					</div>
				{/if}
			</div>

			<!-- "Minu asukoht", then zooming: floating like the tools, in the top-right corner. -->
			<div class="absolute top-2 right-2 flex flex-col items-end gap-2">
				{#if gps?.supported}
					<button
						type="button"
						onclick={toggleMyPosition}
						disabled={!gps.secure}
						aria-label="Minu asukoht"
						aria-pressed={positionOn}
						title={myPositionTitle}
						class={[
							'grid size-11 place-items-center rounded-full shadow-lg ring-1 shadow-stone-900/10 ring-stone-900/10 backdrop-blur-sm transition-colors disabled:text-stone-300',
							positionOn && following
								? 'bg-blue-600 text-white hover:bg-blue-700'
								: positionOn
									? 'bg-white/90 text-blue-600 hover:bg-white'
									: 'bg-white/90 text-stone-600 hover:bg-white hover:text-stone-900',
							positionOn &&
								(gps.status === 'denied' || gps.status === 'unavailable') &&
								'text-amber-600!',
							FOCUS_CLASS
						]}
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
							<circle cx="12" cy="12" r="6.5" />
							<circle cx="12" cy="12" r="2" fill="currentColor" />
							<path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3" />
						</svg>
					</button>
				{/if}
				<div
					class="flex flex-col gap-0.5 rounded-xl bg-white/90 p-1 shadow-lg ring-1 shadow-stone-900/10 ring-stone-900/10 backdrop-blur-sm"
					role="group"
					aria-label="Suumimine"
				>
					{#each zoomButtons as { delta, label, enabled } (delta)}
						<button
							type="button"
							onclick={() => zoomBy?.(delta)}
							disabled={!enabled}
							aria-label={label}
							title={label}
							class={`grid size-9 place-items-center rounded-lg text-stone-600 transition-colors hover:bg-stone-900/5 hover:text-stone-900 disabled:text-stone-300 disabled:hover:bg-transparent ${FOCUS_CLASS}`}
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
								<path d={delta > 0 ? 'M12 5v14M5 12h14' : 'M5 12h14'} />
							</svg>
						</button>
					{/each}
				</div>
			</div>

			<!-- The tools: icon buttons in the bottom-left corner, named by their label. -->
			<div
				class="absolute bottom-2 left-2"
				{@attach (node) => {
					toolBar = node;
					return () => (toolBar = null);
				}}
			>
				{#if lineMenuOpen}
					<!-- Above the distance button: the tool bar is in the map's bottom-left corner. -->
					<div
						role="menu"
						tabindex="-1"
						aria-label="Kauguse mõõtmine"
						onkeydown={lineMenuKey}
						transition:pop
						class="absolute bottom-full left-0 mb-2 flex w-56 flex-col gap-0.5 rounded-xl bg-white/95 p-1 text-sm text-stone-700 shadow-lg ring-1 shadow-stone-900/10 ring-stone-900/10 backdrop-blur-sm"
					>
						{#each lineRows as row (row.id)}
							{@const checked = lineRow === row.id}
							<button
								type="button"
								role="menuitemradio"
								aria-checked={checked}
								tabindex={checked ? 0 : -1}
								onclick={() => chooseLineRow(row.id)}
								disabled={row.disabled}
								title={row.disabled ? row.hint : undefined}
								class={`flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors enabled:hover:bg-stone-100 disabled:opacity-60 ${FOCUS_CLASS}`}
							>
								<svg
									viewBox="0 0 24 24"
									fill="none"
									stroke="currentColor"
									stroke-width="1.8"
									stroke-linecap="round"
									stroke-linejoin="round"
									class={['size-5 shrink-0', checked ? 'text-emerald-800' : 'text-stone-500']}
									aria-hidden="true"
								>
									{@render lineIcon(row.id)}
								</svg>
								<span class="flex flex-1 flex-col">
									<span class={['font-medium', checked ? 'text-emerald-800' : 'text-stone-800']}>
										{row.name}
									</span>
									<span class="text-xs text-stone-500">{row.hint}</span>
								</span>
								{#if checked}
									<svg
										viewBox="0 0 24 24"
										fill="none"
										stroke="currentColor"
										stroke-width="2.2"
										stroke-linecap="round"
										stroke-linejoin="round"
										class="size-4 shrink-0 text-emerald-800"
										aria-hidden="true"
									>
										<path d="M5 12.5 9.5 17 19 7" />
									</svg>
								{/if}
							</button>
						{/each}
					</div>
				{/if}
				<SegmentedControl
					label="Tööriist"
					size="icon"
					options={TOOLS}
					value={toolButton}
					expanded={lineMenuOpen ? 'line' : null}
					onselect={selectToolButton}
				>
					{#snippet icon(id)}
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
							{:else if id === 'line'}
								{@render lineIcon(lineRow)}
							{:else if id === 'area'}
								<path d="M5 8.5 12 4l7 5.5-2.5 9.5h-9L5 8.5Z" />
								<circle cx="5" cy="8.5" r="1.6" fill="currentColor" />
								<circle cx="12" cy="4" r="1.6" fill="currentColor" />
								<circle cx="19" cy="9.5" r="1.6" fill="currentColor" />
								<circle cx="16.5" cy="19" r="1.6" fill="currentColor" />
								<circle cx="7.5" cy="19" r="1.6" fill="currentColor" />
							{:else}
								<!-- A map pin. -->
								<path
									d="M12 21.5s-6.75-6.4-6.75-11.75a6.75 6.75 0 0 1 13.5 0C18.75 15.1 12 21.5 12 21.5Z"
								/>
								<circle cx="12" cy="9.75" r="2.4" />
							{/if}
						</svg>
					{/snippet}
				</SegmentedControl>
			</div>

			<!-- The border question (spec 15 §7.6): a pulsing ring where "Pane piirile" would put
			     the point, and a dot at the GPS point it is about. -->
			{#if map.borderQuestion}
				{@const question = map.borderQuestion}
				<div {@attach pinAt(question.point)} class="pointer-events-none" aria-hidden="true">
					<div class="size-2.5 rounded-full bg-fuchsia-700 ring-2 ring-white"></div>
				</div>
				<div
					{@attach pinAt(question.chosen.point)}
					class="pointer-events-none relative grid size-6 place-items-center"
					data-testid="border-ring"
					aria-hidden="true"
				>
					<span class="absolute inset-0 rounded-full bg-blue-500/40 motion-safe:animate-ping"
					></span>
					<span class="size-3.5 rounded-full border-2 border-blue-600 bg-white"></span>
				</div>
			{/if}

			<!-- The stand, notification or protection popup: an overlay at the clicked point. -->
			<div {@attach attachPopup}>
				{#if popup}
					{@const summary = standSummary(popup.props)}
					<div
						in:pop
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
							{#if popup.notifications.length > 0}
								<section
									class="mt-2 border-t border-stone-100 pt-2"
									aria-labelledby="stand-notifications"
								>
									<p id="stand-notifications" class="font-medium text-stone-800">
										{notificationHeading(popup.notifications.length)}
									</p>
									<ul class="text-stone-600">
										{#each popup.notifications as line, index (index)}
											<li>{line}</li>
										{/each}
									</ul>
								</section>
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
				{:else if notificationPopup}
					{@const heading = notificationHeading(notificationPopup.blocks.length)}
					<!-- The notification popup: the forest notifications at the clicked point. -->
					<div
						in:pop
						class="relative w-72 rounded-lg border border-stone-200 bg-white p-3 text-sm text-stone-700 shadow-lg"
						role="dialog"
						aria-label={heading}
					>
						<button
							type="button"
							{@attach (button) => on(button, 'click', closePopup)}
							aria-label="Sulge"
							class="absolute top-1.5 right-1.5 rounded px-1.5 text-stone-500 hover:bg-stone-100 hover:text-stone-800"
						>
							✕
						</button>
						<p class="pr-6 font-semibold text-stone-900">{heading}</p>
						<div class="mt-2 max-h-64 overflow-y-auto border-t border-stone-100 pt-2">
							<ul class="flex flex-col gap-1.5">
								{#each notificationPopup.blocks as block, index (index)}
									<li>
										<p class="font-semibold text-stone-800">{block.title}</p>
										{#if block.amount}
											<p class="text-xs text-stone-600">{block.amount}</p>
										{/if}
										{#if block.validity}
											<p class="text-xs text-stone-600">{block.validity}</p>
										{/if}
										{#if block.number}
											<p class="text-xs text-stone-500">{block.number}</p>
										{/if}
									</li>
								{/each}
							</ul>
							{#if notificationPopup.protection.length > 0}
								<section
									class="mt-2 border-t border-stone-100 pt-2"
									aria-labelledby="notification-protection"
								>
									<p id="notification-protection" class="font-medium text-stone-800">
										Looduskaitse
									</p>
									<ul class="text-stone-600">
										{#each notificationPopup.protection as line, index (index)}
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
				{:else if openNote}
					<!-- The note popup (spec 14 §6.2): the text and its dates. Editing is in the note
					     box, so this has no text field. Its buttons listen themselves, as the
					     overlay keeps clicks from reaching the page. -->
					<div
						in:pop
						class="relative w-64 rounded-lg border border-stone-200 bg-white p-3 text-sm text-stone-700 shadow-lg"
						role="dialog"
						aria-label="Märge"
					>
						<button
							type="button"
							{@attach (button) => on(button, 'click', closePopup)}
							aria-label="Sulge"
							class="absolute top-1.5 right-1.5 rounded px-1.5 text-stone-500 hover:bg-stone-100 hover:text-stone-800"
						>
							✕
						</button>
						<p class="max-h-64 overflow-y-auto pr-6 break-words whitespace-pre-wrap text-stone-900">
							{openNote.text}
						</p>
						<p class="mt-1 text-xs text-stone-500">{noteDate(openNote)}</p>
						<div class="mt-2 flex gap-1.5 text-xs">
							<button
								type="button"
								{@attach (button) => on(button, 'click', editOpenNote)}
								class={BOX_BUTTON_CLASS}
							>
								Muuda
							</button>
							<button
								type="button"
								{@attach (button) => on(button, 'click', removeOpenNote)}
								class={BOX_BUTTON_CLASS}
							>
								Kustuta
							</button>
						</div>

						<span
							class="absolute -bottom-1.5 left-1/2 size-3 -translate-x-1/2 rotate-45 border-r border-b border-stone-200 bg-white"
							aria-hidden="true"
						></span>
					</div>
				{:else if protectionPopup}
					<!-- The protection popup: everything protected at the clicked point. -->
					<div
						in:pop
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

			<!-- The note box over the whole map, its controls included (spec 14 §6.3). -->
			{#if noteBox}
				<NoteDialog
					heading={noteBox.id === 'draft' ? 'Uus märge' : 'Muuda märget'}
					text={noteBox.text}
					onsave={saveNoteBox}
					oncancel={cancelNoteBox}
					onbackdrop={noteBoxBackdrop}
				/>
			{/if}
		</div>
	</div>
</aside>
