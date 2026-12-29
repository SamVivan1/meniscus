// Per-App Volume Mixer as a drill-down page in Quick Settings.
// Zero polling, zero idle allocations: stream sliders are created only while the submenu is open
// and torn down cleanly when it closes or the extension disables.
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Gvc from 'gi://Gvc';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { QuickMenuToggle, SystemIndicator } from 'resource:///org/gnome/shell/ui/quickSettings.js';
import { Slider } from 'resource:///org/gnome/shell/ui/slider.js';
import { getMixerControl } from 'resource:///org/gnome/shell/ui/status/volume.js';

import {
	normalizeStreamVolume,
	shouldIncludeStream,
	sortStreams,
	streamDisplayName,
} from './mixerData.js';

const UNMUTE_DEFAULT = 0.25;

const MixerIndicator = GObject.registerClass(
	class GlassSurfacesMixerIndicator extends SystemIndicator {
		_init() {
			super._init();
			this.toggle = new QuickMenuToggle({
				title: 'Audio Mixer',
				iconName: 'multimedia-volume-control-symbolic',
				toggleMode: false,
			});
			this.toggle.menu.setHeader(
				'multimedia-volume-control-symbolic',
				'Audio Mixer',
				'Per-app volume & output'
			);
			this.quickSettingsItems.push(this.toggle);
		}
	}
);

export class AppMixer {
	constructor() {
		this._indicator = new MixerIndicator();
		this._toggle = this._indicator.toggle;
		this._control = getMixerControl();
		this._trackedStreams = new Set();
		this._rebuildQueued = false;

		this._appsSection = new PopupMenu.PopupMenuSection();
		this._outputsTitle = new PopupMenu.PopupMenuItem('Output Device', {
			reactive: false,
			can_focus: false,
			style_class: 'glass-mixer-section-title',
		});
		this._outputsSection = new PopupMenu.PopupMenuSection();

		this._toggle.menu.addMenuItem(this._appsSection);
		this._toggle.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
		this._toggle.menu.addMenuItem(this._outputsTitle);
		this._toggle.menu.addMenuItem(this._outputsSection);

		this._toggle.connectObject('clicked', () => this._toggle.menu.open(true), this);
		this._toggle.menu.connectObject('open-state-changed', (_menu, open) => {
			if (open) {
				this._rebuild();
			} else {
				this._clearStreams();
			}
		}, this);

		this._control.connectObject(
			'state-changed', () => this._scheduleRebuild(),
			'stream-added', () => this._scheduleRebuild(),
			'stream-removed', () => this._scheduleRebuild(),
			'stream-changed', () => this._scheduleRebuild(),
			'default-sink-changed', () => this._scheduleRebuild(),
			this
		);

		Main.panel.statusArea.quickSettings.addExternalIndicator(this._indicator);
	}

	_scheduleRebuild() {
		if (!this._toggle?.menu?.isOpen || this._rebuildQueued) {
			return;
		}

		this._rebuildQueued = true;
		queueMicrotask(() => {
			this._rebuildQueued = false;

			if (this._toggle?.menu?.isOpen) {
				this._rebuild();
			}
		});
	}

	_clearStreams() {
		for (const stream of this._trackedStreams) {
			stream.disconnectObject(this);
		}

		this._trackedStreams.clear();
		this._appsSection?.removeAll();
		this._outputsSection?.removeAll();
	}

	_rebuild() {
		this._clearStreams();

		if (this._control.get_state() !== Gvc.MixerControlState.READY) {
			this._appsSection.addMenuItem(new PopupMenu.PopupMenuItem('Audio service unavailable', {
				reactive: false,
				can_focus: false,
				style_class: 'glass-mixer-empty',
			}));
			return;
		}

		const maxNorm = this._control.get_vol_max_norm() || 65536;
		const rawInputs = this._control.get_sink_inputs?.() ?? [];
		const filtered = [];

		for (const stream of rawInputs) {
			const appId = stream.get_application_id?.() ?? '';
			const name = stream.get_name?.() ?? '';
			const description = stream.get_description?.() ?? '';
			const isEvent = Boolean(stream.is_event_stream);

			if (!shouldIncludeStream({ appId, name, description, isEvent })) {
				continue;
			}

			filtered.push({
				stream,
				label: streamDisplayName({ name, description, appId }),
				muted: Boolean(stream.is_muted),
				iconName: stream.get_icon_name?.() || 'audio-x-generic-symbolic',
			});
		}

		const entries = sortStreams(filtered);

		if (entries.length === 0) {
			this._appsSection.addMenuItem(new PopupMenu.PopupMenuItem('No apps playing audio', {
				reactive: false,
				can_focus: false,
				style_class: 'glass-mixer-empty',
			}));
		} else {
			for (const entry of entries) {
				this._appsSection.addMenuItem(this._createStreamItem(entry, maxNorm));
			}
		}

		const defaultSink = this._control.get_default_sink?.();
		const sinks = this._control.get_sinks?.() ?? [];

		if (sinks.length === 0) {
			this._outputsSection.addMenuItem(new PopupMenu.PopupMenuItem('No output devices', {
				reactive: false,
				can_focus: false,
				style_class: 'glass-mixer-empty',
			}));
			return;
		}

		for (const sink of sinks) {
			const label = sink.get_description?.() || sink.get_name?.() || 'Output';
			const item = new PopupMenu.PopupImageMenuItem(label, sink.get_icon_name?.() || 'audio-speakers-symbolic');

			item.setOrnament(sink === defaultSink ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
			item.connect('activate', () => {
				this._control.set_default_sink(sink);
				this._scheduleRebuild();
			});
			this._outputsSection.addMenuItem(item);
		}
	}

	_createStreamItem(entry, maxNorm) {
		const { stream, label, iconName } = entry;
		const item = new PopupMenu.PopupBaseMenuItem({
			reactive: false,
			can_focus: false,
			style_class: 'glass-mixer-item',
		});

		const col = new St.BoxLayout({
			style_class: 'glass-mixer-row',
			orientation: Clutter.Orientation.VERTICAL,
			x_expand: true,
		});

		const head = new St.BoxLayout({
			style_class: 'glass-mixer-head',
			y_align: Clutter.ActorAlign.CENTER,
			x_expand: true,
		});

		const muteBtn = new St.Button({
			style_class: 'icon-button flat glass-mini',
			icon_name: stream.is_muted ? 'audio-volume-muted-symbolic' : iconName,
			accessible_name: stream.is_muted ? `Unmute ${label}` : `Mute ${label}`,
			can_focus: true,
			y_align: Clutter.ActorAlign.CENTER,
		});

		const nameLabel = new St.Label({
			text: label,
			style_class: 'glass-mixer-name',
			x_expand: true,
			y_align: Clutter.ActorAlign.CENTER,
		});

		nameLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;

		const pctLabel = new St.Label({
			style_class: 'glass-mixer-pct',
			y_align: Clutter.ActorAlign.CENTER,
		});

		head.add_child(muteBtn);
		head.add_child(nameLabel);
		head.add_child(pctLabel);

		const slider = new Slider(0);

		slider.add_style_class_name('glass-mixer-slider');
		slider.x_expand = true;
		slider.accessible_name = `${label} volume`;

		let syncing = false;
		const syncUi = () => {
			syncing = true;
			const muted = Boolean(stream.is_muted);
			const ratio = muted ? 0 : normalizeStreamVolume(stream.volume, maxNorm);

			slider.value = ratio;
			pctLabel.text = muted ? 'Mute' : `${Math.round(ratio * 100)}%`;
			muteBtn.icon_name = muted ? 'audio-volume-muted-symbolic' : iconName;
			muteBtn.accessible_name = muted ? `Unmute ${label}` : `Mute ${label}`;
			syncing = false;
		};

		syncUi();

		muteBtn.connect('clicked', () => {
			if (stream.is_muted && stream.volume === 0) {
				stream.set_volume(Math.round(UNMUTE_DEFAULT * maxNorm));
				stream.push_volume();
			}

			stream.change_is_muted(!stream.is_muted);
		});

		slider.connect('notify::value', () => {
			if (syncing) {
				return;
			}

			const value = Math.clamp(slider.value, 0, 1);
			const target = Math.round(value * maxNorm);

			stream.set_volume(target);
			stream.push_volume();

			if (target < 1 && !stream.is_muted) {
				stream.change_is_muted(true);
			} else if (target >= 1 && stream.is_muted) {
				stream.change_is_muted(false);
			}

			pctLabel.text = target < 1 ? 'Mute' : `${Math.round(value * 100)}%`;
		});

		this._trackedStreams.add(stream);
		stream.connectObject(
			'notify::volume', syncUi,
			'notify::is-muted', syncUi,
			this
		);

		col.add_child(head);
		col.add_child(slider);
		item.add_child(col);
		return item;
	}

	destroy() {
		this._clearStreams();
		this._control?.disconnectObject(this);
		this._control = null;
		this._toggle?.menu?.disconnectObject(this);
		this._toggle?.disconnectObject(this);
		this._toggle?.destroy();
		this._toggle = null;
		this._indicator?.destroy();
		this._indicator = null;
	}
}
