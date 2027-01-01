// Kinetic springs for every control of the Shell: what is touched gives, leans after the pointer and shoves its
// neighbours, and whatever opens pours its contents out.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

import { AppFolderDialog } from 'resource:///org/gnome/shell/ui/appDisplay.js';
import { BoxPointer } from 'resource:///org/gnome/shell/ui/boxpointer.js';
import { InjectionManager } from 'resource:///org/gnome/shell/extensions/extension.js';
import { IconGrid } from 'resource:///org/gnome/shell/ui/iconGrid.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { ModalDialog } from 'resource:///org/gnome/shell/ui/modalDialog.js';
import { OsdWindow } from 'resource:///org/gnome/shell/ui/osdWindow.js';
import { PopupBaseMenuItem, PopupMenuSection, PopupSubMenu } from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { GridSearchResults, ListSearchResults } from 'resource:///org/gnome/shell/ui/search.js';
import { Slider } from 'resource:///org/gnome/shell/ui/slider.js';
import { SwitcherList, SwitcherPopup } from 'resource:///org/gnome/shell/ui/switcherPopup.js';
import { WindowPreview } from 'resource:///org/gnome/shell/ui/windowPreview.js';
import { WorkspaceSwitcherPopup } from 'resource:///org/gnome/shell/ui/workspaceSwitcherPopup.js';

import { inwardPull } from './dimpleData.js';
import { Glides } from './glide.js';
import { rubber } from './liquid.js';
import { Jelly, motionAllowed } from './motion.js';
import { GlassPane } from './pane.js';
import { perf } from './perf.js';
import { QuickMotion } from './quick.js';

const REACH = 260;
// Between one of a list and the next, and for all of them, in seconds.
const STEP = 0.04;
const CASCADE = 0.36;

export function middle(actor) {
	const [x, y] = actor.get_transformed_position();
	const [width, height] = actor.get_transformed_size();

	return [x + width / 2, y + height / 2];
}

const isControl = actor => actor instanceof St.Button || actor instanceof PopupBaseMenuItem || actor instanceof Slider
	|| actor instanceof St.Entry || !!actor.has_style_class_name?.('panel-button');

/** What `container` stacks up, past any wrappers. */
export function rowsOf(container) {
	const children = container.get_children().filter(child => child.visible && !(child instanceof GlassPane)
		&& !(child instanceof St.ScrollBar));

	if (children.length === 1 && children[0].get_n_children()) {
		return rowsOf(children[0]);
	}

	return children.flatMap(child => child._delegate instanceof PopupMenuSection ? rowsOf(child) : [child]);
}

function inDock(actor) {
	for (; actor; actor = actor.get_parent()) {
		if (actor.has_style_class_name?.('liquid-dock')) {
			return true;
		}
	}

	return false;
}

export class KineticMotion {
	/** @param {boolean} waterfall whether lists come in one by one */
	constructor(waterfall) {
		this._waterfall = waterfall;
		this.scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
		// Actor -> its jelly. Those that a pane of glass made stay with the pane.
		this._jellies = new Map();
		this._borrowed = new Set();
		this._depressed = new Set();
		this._pressed = null;
		this._injections = new InjectionManager();

		const { quickSettings, dateMenu } = Main.panel.statusArea;

		this._dateMenu = dateMenu;

		this._quick = quickSettings ? new QuickMotion(quickSettings.menu, this) : null;
		this._hookSurfaces();
		this._glides = new Glides();

		// A filter, because open menus grab the input and nothing else would see it.
		this._filter = Clutter.event_add_filter(global.stage, event => {
			switch (event.type()) {
			case Clutter.EventType.BUTTON_PRESS:
			case Clutter.EventType.TOUCH_BEGIN:
				this._press(event);
				break;
			case Clutter.EventType.MOTION:
			case Clutter.EventType.TOUCH_UPDATE:
				if (this._pressed) {
					this._follow(event);
				}

				if (Main.modalCount > 0 || Main.overview.visible || this._pressed || this._glides.hasActive) {
					this._reachCoords = event.get_coords();
					this._reachLaterId ||= global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
						this._reachLaterId = 0;

						if (this._reachCoords) {
							const [x, y] = this._reachCoords;

							this._reachCoords = null;
							this._glides.reach(global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y));
						}

						return GLib.SOURCE_REMOVE;
					});
				}
				break;
			case Clutter.EventType.BUTTON_RELEASE:
			case Clutter.EventType.TOUCH_END:
			case Clutter.EventType.TOUCH_CANCEL:
				this.release();
				break;
			}

			return Clutter.EVENT_PROPAGATE;
		});
	}

	destroy() {
		if (this._reachLaterId) {
			global.compositor.get_laters().remove(this._reachLaterId);
			this._reachLaterId = 0;
		}

		this._reachCoords = null;
		Clutter.event_remove_filter(this._filter);
		this._injections.clear();
		this._injections = null;
		this._quick?.destroy();
		this._glides.destroy();
		Main.messageTray._bannerBin.disconnectObject(this);
		Main.screenshotUI?._panel.disconnectObject(this);
		this._appGrid.disconnectObject(this);
		this._dateMenu?._messageList._messageView.disconnectObject(this);
		this._jellies.forEach((jelly, actor) => {
			actor.disconnectObject(this);
			jelly.destroy();
		});
		this._jellies.clear();
		this._borrowed.forEach(jelly => {
			jelly._actor?.disconnectObject(this._borrowed);
			jelly.stop();
		});
		this._borrowed.clear();
		this._releaseDepressed();
		this._pressed = null;
	}

	/** The jelly of `actor`, or nothing while someone else moves it. */
	jelly(actor) {
		const known = Jelly.of(actor);

		if (known?.moving) {
			return known;
		}

		if (actor.scale_x !== 1 || actor.scale_y !== 1 || actor.translation_x || actor.translation_y
			|| ['scale-x', 'scale-y', 'translation-x', 'translation-y'].some(name => actor.get_transition(name))) {
			return null;
		}

		if (known) {
			if (!this._jellies.has(actor) && !this._borrowed.has(known)) {
				this._borrowed.add(known);
				actor.connectObject('destroy', () => this._borrowed.delete(known), this._borrowed);
			}

			return known;
		}

		const jelly = new Jelly(actor, 12 * this.scale);

		this._jellies.set(actor, jelly);
		actor.connectObject('destroy', () => this._jellies.delete(actor), this);

		return jelly;
	}

	/**
	 * One after the other, like a waterfall. What is further along also starts further away and hangs on a softer spring.
	 *
	 * @param {Clutter.Actor[]} actors
	 * @param {number} x
	 * @param {number} y
	 * @param {number} [first] how many came before these
	 */
	flow(actors, x, y, first = 0) {
		if (!this._waterfall || !motionAllowed() || !perf.allowWaterfall()) {
			return;
		}

		const step = Math.min(STEP, CASCADE / actors.length);

		actors.forEach((actor, index) => {
			const depth = actors.length > 1 ? index / (actors.length - 1) : 1;
			const part = (0.25 + 0.75 * depth) * this.scale;

			// A container shows before what is in it.
			this._onceMapped(actor, () => {
				const jelly = this.jelly(actor);

				jelly?.tune(520 - 180 * depth, 0.62);
				jelly?.pour(x * part, y * part, Math.min(CASCADE, (first + index) * step));
			});
		});
	}

	/** Neighbours get shoved away, the closer the harder. */
	ripple(source, strength, neighbours = this._neighbours(source)) {
		if (!perf.allowRipples()) {
			return;
		}

		const [x, y] = middle(source);

		for (const actor of neighbours) {
			const [ax, ay] = middle(actor);
			const [right, down] = [ax - x, ay - y];
			const distance = Math.hypot(right, down);
			const force = strength * (1 - distance / (REACH * this.scale)) * this.scale;

			if (actor !== source && distance && force > 0) {
				const jelly = this.jelly(actor);

				jelly?.kick(right / distance * force, down / distance * force);
				jelly?.push(-force / 5, -force / 5);
			}
		}
	}

	/** Neighbours lean inward and sink subtly toward the pressed control like taut cloth or water. */
	_depressNeighbours(control) {
		if (!perf.allowRipples()) {
			return;
		}

		const [x, y] = middle(control);

		for (const actor of this._neighbours(control)) {
			if (actor === control) {
				continue;
			}

			const [ax, ay] = middle(actor);
			const { leanX, leanY, sink } = inwardPull(ax - x, ay - y, REACH, this.scale);

			if (!leanX && !leanY && !sink) {
				continue;
			}

			const jelly = this.jelly(actor);

			if (!jelly) {
				continue;
			}

			jelly.tune(380, 0.72);
			jelly.lean(leanX, leanY);
			jelly.hold(sink, sink);

			if (!this._depressed.has(actor)) {
				this._depressed.add(actor);
				actor.connectObject('destroy', () => this._depressed.delete(actor), this._depressed);
			}
		}
	}

	_releaseDepressed() {
		for (const actor of this._depressed) {
			actor.disconnectObject(this._depressed);

			const jelly = Jelly.of(actor);

			if (jelly) {
				jelly.tune(340, 0.58);
				jelly.lean(0, 0);
				jelly.hold(0, 0);
			}
		}

		this._depressed.clear();
	}

	release() {
		const control = this._pressed;

		this._pressed = null;
		this._releaseDepressed();

		if (!control) {
			return;
		}

		const jelly = Jelly.of(control);

		jelly?.hold(0, 0);
		jelly?.lean(0, 0);

		if (!sliderOf(control)) {
			jelly?.push(32 * this.scale, 24 * this.scale);
		}
	}

	_after(prototype, method, react) {
		this._injections.overrideMethod(prototype, method, original => function (...args) {
			const result = original.apply(this, args);

			react(this, result, ...args);

			return result;
		});
	}

	/** Calls back once `actor` shows, which may be right now. */
	_onceMapped(actor, react) {
		const key = {};

		if (actor.mapped) {
			react();
			return;
		}

		actor.connectObject('notify::mapped', () => {
			actor.disconnectObject(key);

			if (this._injections) {
				react();
			}
		}, key);
	}

	_hookSurfaces() {
		const motion = this;

		this._after(BoxPointer.prototype, 'open', pointer => {
			const box = pointer.bin.get_child();

			if (box === this._dateMenu?.menu.box) {
				const { _messageList: list, _date: date, _calendar: calendar, _displaysSection: displays } = this._dateMenu;

				this.flow([...this._notifications(), list._clearButton].filter(actor => actor.visible), 0, -20);
				this.flow([date, calendar, ...displays.child.get_children()].filter(actor => actor.visible), 0, -20);
			} else if (box?.has_style_class_name?.('popup-menu-content') && !this._quick?.owns(box)) {
				this.flow(rowsOf(box), 0, -16);
			}
		});
		this._after(PopupSubMenu.prototype, 'open', menu => {
			this.flow(rowsOf(menu.box), 0, -14);
			this.shoveBelow(menu.sourceActor, this._neighbours(menu.sourceActor), 160);
		});
		this._after(ModalDialog.prototype, 'open', dialog =>
			this.flow([...rowsOf(dialog.contentLayout), ...dialog.buttonLayout.get_children()], 0, 18));
		this._after(AppFolderDialog.prototype, 'popup', dialog => this._pourIcons(dialog._view._grid));
		this._after(WindowPreview.prototype, 'showOverlay', preview => this.jelly(preview)?.push(45 * this.scale, 40 * this.scale));
		this._after(WorkspaceSwitcherPopup.prototype, 'display', (popup, _result, active) => {
			for (const { _list: list } of popup) {
				this.jelly(list.get_child_at_index(active))?.push(90 * this.scale, 60 * this.scale);
			}
		});

		for (const { prototype } of [ListSearchResults, GridSearchResults]) {
			this._after(prototype, '_createResultDisplay', (_results, display) =>
				this._onceMapped(display, () =>
					this.flow([display], 0, 14, display.get_parent().get_children().indexOf(display))));
		}

		this._injections.overrideMethod(OsdWindow.prototype, 'show', original => function () {
			const shown = this.visible;

			original.call(this);

			if (!shown) {
				motion.flow([this._icon, this._vbox], 0, 12);
			} else if (motionAllowed()) {
				// Turned up or down while it shows. Wide and short, the pill would squash and the icon spill out if either grew.
				motion.jelly(this._hbox)?.push(60 * motion.scale, 0);
			}
		});
		this._injections.overrideMethod(SwitcherPopup.prototype, '_showImmediately', original => function () {
			const waited = this._initialDelayTimeoutId !== 0;

			original.call(this);

			if (waited) {
				motion.flow(this._switcherList._items, 0, 16);
			}
		});
		this._injections.overrideMethod(SwitcherList.prototype, 'highlight', original => function (index, ...args) {
			const before = this._highlighted;
			const item = this._items[index];

			original.call(this, index, ...args);

			if (item) {
				motion._glides.choose(this, item, args[0]);
			}

			if (item?.mapped && index !== before) {
				motion.jelly(item)?.push(70 * motion.scale, 55 * motion.scale);
				motion.ripple(item, 60, this._items);
			}
		});
		this._injections.overrideMethod(IconGrid.prototype, 'goToPage', original => function (page, animate = true) {
			const before = this.currentPage;

			original.call(this, page, animate);

			if (animate && this.mapped && this.currentPage !== before) {
				motion.flow(motion._icons(this), 26 * Math.sign(this.currentPage - before), 0);
			}
		});

		// A stack of notifications deals out its cards. The one on top is there already.
		this._dateMenu?._messageList._messageView.connectObject('notify::expanded-group', ({ expandedGroup: group }) => {
			if (group) {
				const [, , ...stack] = group.get_children();

				this.flow([stack.pop(), ...stack], 0, -16);
			}
		}, this);

		this._appGrid = Main.overview._overview.controls.appDisplay._grid;
		this._appGrid.connectObject('notify::mapped', grid => grid.mapped && this._pourIcons(grid), this);
		Main.screenshotUI?._panel.connectObject('notify::mapped', panel => panel.mapped && this.flow(rowsOf(panel), 0, 16), this);
		Main.messageTray._bannerBin.connectObject('child-added', (_bin, banner) => {
			if (!(banner instanceof GlassPane)) {
				const from = Main.messageTray._bannerBin.y_align === Clutter.ActorAlign.END ? 10 : -10;

				this._onceMapped(banner, () => this.flow(rowsOf(banner), 0, from));
			}
		}, this);
	}

	/** What the notification list holds, in the order that it shows. */
	_notifications() {
		return this._dateMenu._messageList._messageView.messages.map(message => message.get_parent());
	}

	_icons(grid) {
		return grid.nPages ? grid.getItemsAtPage(grid.currentPage).filter(icon => icon.visible) : [];
	}

	_pourIcons(grid) {
		this.flow(this._icons(grid), 0, 24);
	}

	shoveBelow(source, actors, force) {
		const y = middle(source)[1];

		if (!motionAllowed()) {
			return;
		}

		for (const actor of actors) {
			if (actor !== source && middle(actor)[1] > y) {
				this.jelly(actor)?.kick(0, force * this.scale);
			}
		}
	}

	_neighbours(control) {
		const tiles = this._quick?.tiles() ?? [];

		if (tiles.includes(control)) {
			return tiles;
		}

		// Some controls sit alone in a wrapper, such as those in the panel.
		let unit = control;

		if (unit.get_parent()?.get_n_children() === 1) {
			unit = unit.get_parent();
		}

		return unit.get_parent()?.get_children().filter(actor => actor !== unit && actor.mapped
			&& (isControl(actor) || actor.get_n_children() === 1 && isControl(actor.get_first_child()))) ?? [];
	}

	_controlOf(actor) {
		const tile = this._quick?.tileOf(actor);

		if (tile) {
			return tile;
		}

		while (actor && !isControl(actor)) {
			actor = actor.get_parent();
		}

		// The dock has its own motion.
		return actor && !inDock(actor) ? actor : null;
	}

	_press(event) {
		const actor = global.stage.get_event_actor(event);

		// Dragging a window remembers the size that it had here.
		for (let parent = actor; parent; parent = parent.get_parent()) {
			if (parent instanceof WindowPreview) {
				Jelly.of(parent)?.stop();
			}
		}

		const control = motionAllowed() ? this._controlOf(actor) : null;
		const jelly = control && this.jelly(control);

		if (!jelly) {
			return;
		}

		this._pressed = control;
		jelly.tune(480, 0.55);
		this._follow(event);
		this._depressNeighbours(control);
	}

	_follow(event) {
		const control = this._pressed;

		if (!control) {
			return;
		}

		const [x, y] = event.get_coords();
		const jelly = Jelly.of(control);
		const slider = sliderOf(control);

		if (slider) {
			// Past its end the slider stretches like rubber, with the other end staying where it is.
			const [left] = slider.get_transformed_position();
			const over = x - Math.clamp(x, left, left + slider.width);
			const pull = rubber(over, 10 * this.scale);

			jelly?.hold(Math.abs(pull) / 2, Math.abs(pull) / -4);
			jelly?.lean(pull / 2, 0);
			return;
		}

		const [centerX, centerY] = middle(control);
		// Text that is being selected stays below the pointer.
		const reach = control instanceof St.Entry ? 0 : 6 * this.scale;
		const [right, down] = reach ? [rubber(x - centerX, reach), rubber(y - centerY, reach)] : [0, 0];

		jelly?.hold(-Math.min(4 * this.scale, control.width * 0.06) + Math.abs(right) / 4,
			-Math.min(3 * this.scale, control.height * 0.06) + Math.abs(down) / 4);
		jelly?.lean(right, down);
	}
}

function sliderOf(control) {
	return control instanceof Slider ? control : control.slider;
}
