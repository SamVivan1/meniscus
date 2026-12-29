// The part of the kinetic motion that only Quick Settings has: toggles, sliders,
// and macOS Control Center style drill-down submenu pages (zero accordion overflow).
import Clutter from 'gi://Clutter';
import St from 'gi://St';

import { InjectionManager } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import { Spring } from './liquid.js';
import { motionAllowed } from './motion.js';
import { perf } from './perf.js';

const PAGE_STIFFNESS = 320;
const PAGE_DAMPING = 0.82;

export class QuickMotion {
	/**
	 * @param {QuickSettingsMenu} menu
	 * @param {KineticMotion} motion
	 */
	constructor(menu, motion) {
		this._menu = menu;
		this._motion = motion;
		this._scale = motion.scale;
		this._items = new Set();
		// submenu -> { yConstraint, backButton, scroll, wrapped }
		this._menus = new Map();
		this._injections = new InjectionManager();
		this._hookedProto = null;
		this._activeSubmenu = null;
		this._closingSubmenu = null;
		this._part = new Spring(0, PAGE_STIFFNESS, PAGE_DAMPING);
		this._fg = false;

		this._timeline = new Clutter.Timeline({ actor: this._menu.box, duration: 1000, repeat_count: -1 });
		this._timeline.connect('new-frame', () => this._tick(this._timeline.get_delta() / 1000));

		this._placeholder = this._menu._grid.get_children().find(child =>
			child.get_constraints().some(c => c instanceof Clutter.BindConstraint && c.source === this._menu._overlay));
		this._placeholderConstraints = this._placeholder
			? this._placeholder.get_constraints().filter(c => c instanceof Clutter.BindConstraint)
			: [];

		// Keep the main panel crisp (no dimming behind drill-down pages).
		if (this._menu._dimEffect) {
			this._menu._dimEffect.connectObject('notify::enabled', effect => {
				if ((this._activeSubmenu || this._closingSubmenu) && effect.enabled) {
					effect.enabled = false;
				}
			}, this);
		}

		menu.connectObject('open-state-changed', (_menu, open) => {
			if (open) {
				this._flowIn();
			} else {
				this._restoreImmediate();
				motion.release();
			}
		}, this);
		// The Shell places the submenus by the grid, and gets it wrong while the panel is still swelling.
		menu.box.connectObject('notify::scale-y', () => {
			if (menu.box.scale_x === 1 && menu.box.scale_y === 1) {
				menu._grid.notify('x');
				menu._grid.notify('y');
			}
		}, this);
	}

	destroy() {
		this._timeline?.stop();
		this._endFg();
		this._injections?.clear();
		this._injections = null;
		this._hookedProto = null;

		this._menu._dimEffect?.disconnectObject(this);
		this._restoreImmediate();

		for (const [submenu, meta] of this._menus) {
			submenu.box.remove_style_class_name('glass-qs-page');
			submenu.actor.remove_style_class_name('glass-qs-page-container');

			if (meta.yConstraint) {
				meta.yConstraint.enabled = true;
			}

			if (meta.headerRow && meta.headerRow.get_parent()) {
				const hdr = submenu._header;

				meta.headerRow.remove_child(hdr);
				meta.headerRow.destroy();
				submenu.box.insert_child_at_index(hdr, 0);
			} else if (meta.backButton && meta.backButton.get_parent()) {
				meta.backButton.destroy();
			}

			if (meta.styled) {
				for (const [actor, cls] of meta.styled) {
					actor.remove_style_class_name(cls);
				}
			}

			if (meta.scroll && meta.wrapped) {
				const parent = meta.scroll.get_parent();

				if (parent) {
					const inner = meta.scroll.get_child();

					if (inner) {
						for (const child of inner.get_children()) {
							inner.remove_child(child);
							submenu.box.add_child(child);
						}
					}

					meta.scroll.destroy();
				}
			}
		}

		this._menus.clear();
		this._placeholderConstraints.forEach(c => (c.enabled = true));

		if (this._placeholder) {
			this._placeholder.height = -1;
		}

		this._menu.disconnectObject(this);
		this._menu.box.disconnectObject(this);
		this._items.forEach(item => {
			item.disconnectObject(this);
			item.slider?.disconnectObject(this);
		});
		this._items.clear();
	}

	owns(box) {
		return box === this._menu.box;
	}

	/** The toggle, slider or round button that `actor` is part of. */
	tileOf(actor) {
		if (!this._menu.isOpen || this._activeSubmenu) {
			return null;
		}

		const tiles = this.tiles();

		while (actor && !tiles.includes(actor)) {
			actor = actor.get_parent();
		}

		return actor;
	}

	tiles() {
		return this._menu._grid.get_children().flatMap(item => {
			if (!(item instanceof St.Widget) || !item.visible) {
				return [];
			}

			return item.has_style_class_name('quick-settings-system-item')
				? item.child.get_children().filter(child => child instanceof St.Button && child.visible)
				: [item];
		});
	}

	_gridItems() {
		return this._cachedGridItems ?? this._menu._grid.get_children().filter(child => child !== this._placeholder);
	}

	_beginFg() {
		if (!this._fg) {
			this._fg = true;
			perf.beginForeground();
		}
	}

	_endFg() {
		if (this._fg) {
			this._fg = false;
			perf.endForeground();
		}
	}

	// Items come and go with the hardware, so new ones are looked for whenever the panel opens.
	_adopt() {
		for (const item of this._menu._grid.get_children()) {
			if (!(item instanceof St.Widget) || this._items.has(item)) {
				continue;
			}

			this._items.add(item);
			item.connectObject('destroy', () => {
				this._items.delete(item);

				if (item.menu) {
					this._menus.delete(item.menu);
				}
			}, this);

			if (item.slider) {
				let last = item.slider.value;

				item.slider.connectObject('notify::value', slider => {
					this._slide(item, (slider.value - last) * slider.width);
					last = slider.value;
				}, this);
			} else if (item instanceof St.Button) {
				item.connectObject('notify::checked', () => {
					if (item.mapped && !this._activeSubmenu) {
						this._motion.jelly(item)?.push(70 * this._scale, 55 * this._scale);
						this._motion.ripple(item, 80, this.tiles());
					}
				}, this);
			}

			if (item.menu) {
				this._prepareSubmenu(item.menu);
			}
		}
	}

	_hookSubmenuProto(submenu) {
		const proto = Object.getPrototypeOf(submenu);

		if (this._hookedProto === proto) {
			return;
		}

		this._hookedProto = proto;
		const quickMotion = this;

		this._injections.overrideMethod(proto, 'open', original => function (params = {}) {
			if (!quickMotion._menus.has(this)) {
				return original.call(this, params);
			}

			if (!PopupMenu.PopupMenuBase.prototype.open.call(this, params)) {
				return false;
			}

			this.actor.show();
			quickMotion._openSubmenu(this, params?.animate !== false);
			return true;
		});

		this._injections.overrideMethod(proto, 'close', original => function (params = {}) {
			if (!quickMotion._menus.has(this)) {
				return original.call(this, params);
			}

			if (!PopupMenu.PopupMenuBase.prototype.close.call(this, params)) {
				return false;
			}

			quickMotion._closeSubmenu(this, params?.animate !== false);
			return true;
		});
	}

	_prepareSubmenu(submenu) {
		if (this._menus.has(submenu)) {
			return;
		}

		this._hookSubmenuProto(submenu);

		const yConstraint = submenu.actor.get_constraints().find(
			c => c instanceof Clutter.BindConstraint && c.coordinate === Clutter.BindCoordinate.Y);

		submenu.box.add_style_class_name('glass-qs-page');
		submenu.actor.add_style_class_name('glass-qs-page-container');

		let backButton = null;
		let headerRow = null;

		if (submenu._header && submenu._header.get_parent() === submenu.box) {
			backButton = new St.Button({
				style_class: 'icon-button flat glass-qs-back',
				icon_name: 'go-previous-symbolic',
				accessible_name: 'Back',
				can_focus: true,
				y_align: Clutter.ActorAlign.CENTER,
			});
			backButton.connect('clicked', () => submenu.close({ animate: true }));

			headerRow = new St.BoxLayout({
				style_class: 'glass-qs-header-row',
				x_expand: true,
				y_align: Clutter.ActorAlign.CENTER,
			});
			submenu.box.remove_child(submenu._header);
			submenu._header.x_expand = true;
			headerRow.add_child(backButton);
			headerRow.add_child(submenu._header);
			submenu.box.insert_child_at_index(headerRow, 0);
		}

		this._menus.set(submenu, { yConstraint, backButton, headerRow, scroll: null, wrapped: null });
	}

	_ensureScrollable(submenu) {
		const meta = this._menus.get(submenu);

		if (!meta || meta.scroll) {
			return;
		}

		const monitor = Main.layoutManager.primaryMonitor;
		const maxListPx = Math.round(Math.min(360 * this._scale, (monitor?.height ?? 900) * 0.54));
		const headerActor = meta.headerRow ?? submenu._header;
		const movable = submenu.box.get_children().filter(child => child !== headerActor);

		if (movable.length === 0) {
			return;
		}

		const inner = new St.BoxLayout({
			style_class: 'glass-qs-scroll-box',
			orientation: Clutter.Orientation.VERTICAL,
			x_expand: true,
		});
		const styled = [];
		let sawSeparator = false;

		for (const child of movable) {
			submenu.box.remove_child(child);

			if (child.has_style_class_name?.('popup-separator-menu-item')) {
				sawSeparator = true;
			} else if (child._delegate instanceof PopupMenu.PopupMenuSection
				|| child.has_style_class_name?.('popup-menu-section')) {
				if (!child.has_style_class_name?.('glass-qs-section-card')) {
					child.add_style_class_name('glass-qs-section-card');
					styled.push([child, 'glass-qs-section-card']);
				}
			} else if (sawSeparator && child.has_style_class_name?.('popup-menu-item')
				&& !child.has_style_class_name?.('glass-qs-section-label')) {
				child.add_style_class_name('glass-qs-footer-item');
				styled.push([child, 'glass-qs-footer-item']);
			}

			inner.add_child(child);
		}

		meta.styled = styled;

		const scroll = new St.ScrollView({
			style_class: 'glass-qs-scroll',
			hscrollbar_policy: St.PolicyType.NEVER,
			vscrollbar_policy: St.PolicyType.AUTOMATIC,
			overlay_scrollbars: true,
			x_expand: true,
			y_expand: true,
			style: `max-height: ${Math.round(maxListPx / this._scale)}px;`,
			child: inner,
		});

		submenu.box.add_child(scroll);
		meta.scroll = scroll;
		meta.wrapped = movable;
	}

	_flowIn() {
		this._adopt();
		this._motion.flow(this.tiles(), 0, -20);
	}

	_openSubmenu(submenu, animate) {
		if (this._activeSubmenu && this._activeSubmenu !== submenu) {
			this._finishClose(this._activeSubmenu);
		}

		const meta = this._menus.get(submenu);

		this._ensureScrollable(submenu);
		this._closingSubmenu = null;
		this._activeSubmenu = submenu;
		this._cachedGridItems = this._menu._grid.get_children().filter(child => child !== this._placeholder);

		// Prevent GNOME's accordion placeholder from pushing toggles off-screen.
		this._placeholderConstraints.forEach(c => (c.enabled = false));

		if (meta?.yConstraint) {
			meta.yConstraint.enabled = false;
		}

		submenu.actor.remove_all_transitions();
		submenu.box.remove_all_transitions();
		submenu.actor.y = 0;

		if (this._menu._dimEffect) {
			this._menu._dimEffect.enabled = false;
		}

		this._menu.box.add_style_class_name('glass-qs-drilled');
		this._menu._grid.reactive = false;

		const monitor = Main.layoutManager.primaryMonitor;
		const maxCardH = Math.round((monitor?.height ?? 900) * 0.68);
		const gridWidth = this._menu._grid.width || -1;
		const gridBaseH = Math.max(120, this._menu._grid.height - (this._placeholder?.height ?? 0));

		submenu.actor.height = -1;
		const [, pageNatH] = submenu.box.get_preferred_height(gridWidth);
		const clampedPageH = Math.min(pageNatH, maxCardH);

		submenu.actor.height = clampedPageH;

		if (this._placeholder) {
			this._placeholder.height = Math.max(0, clampedPageH - gridBaseH);
		}

		this._part.target = 1;

		if (!animate || !motionAllowed()) {
			this._timeline.stop();
			this._endFg();
			this._part.settle();
			this._apply(submenu, 1);
			return;
		}

		this._part.tune(perf.stiffness(PAGE_STIFFNESS), perf.damping(PAGE_DAMPING));
		this._apply(submenu, this._part.value);
		if (!this._timeline.is_playing()) {
			this._firstFrame = true;
		}
		this._beginFg();
		this._timeline.start();
	}

	_closeSubmenu(submenu, animate) {
		if (this._activeSubmenu !== submenu && this._closingSubmenu !== submenu) {
			this._finishClose(submenu);
			return;
		}

		this._activeSubmenu = null;
		this._closingSubmenu = submenu;
		this._part.target = 0;

		if (!animate || !motionAllowed()) {
			this._timeline.stop();
			this._endFg();
			this._part.settle();
			this._finishClose(submenu);
			return;
		}

		this._part.tune(perf.stiffness(PAGE_STIFFNESS), perf.damping(PAGE_DAMPING));
		if (!this._timeline.is_playing()) {
			this._firstFrame = true;
		}
		this._beginFg();
		this._timeline.start();
	}

	_tick(seconds) {
		perf.sample(seconds);
		const dt = this._firstFrame ? Math.min(seconds, 1 / 60) : seconds;

		this._firstFrame = false;
		this._part.step(dt);

		const submenu = this._activeSubmenu ?? this._closingSubmenu;

		if (!submenu) {
			this._timeline.stop();
			this._endFg();
			return;
		}

		if (this._closingSubmenu && this._part.value < 0.02) {
			this._timeline.stop();
			this._endFg();
			this._part.settle();
			this._finishClose(this._closingSubmenu);
			return;
		}

		if (this._part.rests(0.002 * perf.restScale())) {
			this._timeline.stop();
			this._endFg();
			this._part.tune(perf.stiffness(PAGE_STIFFNESS), perf.damping(PAGE_DAMPING));
		this._apply(submenu, this._part.value);
			return;
		}

		this._part.tune(perf.stiffness(PAGE_STIFFNESS), perf.damping(PAGE_DAMPING));
		this._apply(submenu, this._part.value);
	}

	_apply(submenu, part) {
		const p = Math.clamp(part, 0, 1);
		const gridOpacity = Math.round(255 * (1 - p));
		const gridShift = -18 * this._scale * p;

		for (const child of this._gridItems()) {
			child.opacity = gridOpacity;
			child.translation_x = gridShift;
		}

		submenu.box.opacity = Math.round(255 * p);
		submenu.box.translation_x = 22 * this._scale * (1 - p);
	}

	_finishClose(submenu) {
		const meta = this._menus.get(submenu);

		submenu.box.opacity = 255;
		submenu.box.translation_x = 0;
		submenu.actor.height = 0;
		submenu.actor.hide();
		submenu.emit('menu-closed');

		if (meta?.yConstraint) {
			meta.yConstraint.enabled = true;
		}

		if (this._closingSubmenu === submenu) {
			this._closingSubmenu = null;
		}

		if (this._activeSubmenu === submenu) {
			this._activeSubmenu = null;
		}

		this._menu.box.remove_style_class_name('glass-qs-drilled');
		this._menu._grid.reactive = true;

		if (this._placeholder) {
			this._placeholder.height = 0;
		}

		for (const child of this._gridItems()) {
			child.opacity = 255;
			child.translation_x = 0;
		}

		this._cachedGridItems = null;
	}

	_restoreImmediate() {
		this._timeline?.stop();
		this._endFg();
		this._part.value = 0;
		this._part.target = 0;
		this._part.velocity = 0;

		const current = this._activeSubmenu ?? this._closingSubmenu;

		if (current) {
			this._finishClose(current);
		} else {
			this._menu.box.remove_style_class_name('glass-qs-drilled');
			this._menu._grid.reactive = true;

			for (const child of this._gridItems()) {
				child.opacity = 255;
				child.translation_x = 0;
			}

			this._cachedGridItems = null;
		}
	}

	/** Longer the way it goes, thinner the other, and dragged along a little. */
	_slide(item, distance) {
		if (item.mapped) {
			const speed = Math.clamp(distance, -40 * this._scale, 40 * this._scale);
			const jelly = this._motion.jelly(item);

			jelly?.push(Math.abs(speed) * 2.5, -Math.abs(speed));
			jelly?.kick(speed * 2, 0);
		}
	}
}
