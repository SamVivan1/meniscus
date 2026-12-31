// The part of the kinetic motion that only Quick Settings has: toggles, sliders,
// and macOS Control Center style drill-down submenu pages with dynamic viewport sizing
// and adaptive shrink/grow height (Option A).
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

import { InjectionManager } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import { Spring } from './liquid.js';
import { motionAllowed } from './motion.js';
import { perf } from './perf.js';
import {
	COMPACT_WORKAREA_LOGICAL_HEIGHT,
	computeQuickPageLayout,
	partitionSubmenuChildren,
} from './quickLayout.js';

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
		this._scale = this._currentScale();
		this._items = new Set();
		// submenu -> { yConstraint, backButton, headerRow, scroll, inner, footerBox, wrapped, styled, hiddenSeps, lastMaxScrollCssPx, needsScroll, compact }
		this._menus = new Map();
		this._injections = new InjectionManager();
		this._hookedProto = null;
		this._activeSubmenu = null;
		this._closingSubmenu = null;
		this._part = new Spring(0, PAGE_STIFFNESS, PAGE_DAMPING);
		this._heightSpring = new Spring(0, PAGE_STIFFNESS, PAGE_DAMPING);
		this._gridBaseH = 0;
		this._targetPageH = 0;
		this._relayoutLaterId = 0;
		this._measuring = false;
		this._destroyed = false;
		this._fg = false;
		this._firstFrame = false;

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

		// React to display resolution, workArea (dock/panel), and fractional/integer scale changes.
		Main.layoutManager.connectObject(
			'monitors-changed', () => this._onDisplayChanged(),
			this
		);
		global.display.connectObject(
			'workareas-changed', () => this._onDisplayChanged(),
			this
		);
		St.ThemeContext.get_for_stage(global.stage).connectObject(
			'notify::scale-factor', () => this._onDisplayChanged(),
			this
		);

		menu.connectObject('open-state-changed', (_menu, open) => {
			if (open) {
				this._scale = this._currentScale();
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

	_currentScale() {
		const scale = St.ThemeContext.get_for_stage(global.stage)?.scale_factor ?? this._motion.scale ?? 1;

		return Number.isFinite(scale) && scale > 0 ? scale : 1;
	}

	_onDisplayChanged() {
		if (this._destroyed) {
			return;
		}

		this._scale = this._currentScale();

		if (this._activeSubmenu) {
			this._scheduleSubmenuMeasure();
		}
	}

	_cancelPendingMeasure() {
		if (this._relayoutLaterId) {
			global.compositor.get_laters().remove(this._relayoutLaterId);
			this._relayoutLaterId = 0;
		}
	}

	_scheduleSubmenuMeasure() {
		if (this._destroyed || !this._activeSubmenu || this._relayoutLaterId) {
			return;
		}

		this._relayoutLaterId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
			this._relayoutLaterId = 0;
			this._runScheduledMeasure();
			return GLib.SOURCE_REMOVE;
		});
	}

	_runScheduledMeasure() {
		if (this._destroyed || !this._activeSubmenu) {
			return;
		}

		const submenu = this._activeSubmenu;
		const layout = this._measureSubmenuLayout(submenu);

		if (!layout) {
			return;
		}

		if (Math.abs(layout.targetPageH - this._targetPageH) < 1) {
			return;
		}

		this._targetPageH = layout.targetPageH;
		this._heightSpring.target = layout.targetPageH;

		if (!motionAllowed()) {
			this._heightSpring.settle();
			this._apply(submenu, this._part.value, this._targetPageH);
			return;
		}

		this._heightSpring.tune(perf.stiffness(PAGE_STIFFNESS), perf.damping(PAGE_DAMPING));

		if (!this._timeline.is_playing()) {
			this._firstFrame = true;
			this._beginFg();
			this._timeline.start();
		}
	}

	destroy() {
		this._destroyed = true;
		this._cancelPendingMeasure();
		this._timeline?.stop();
		this._timeline = null;
		this._endFg();
		this._injections?.clear();
		this._injections = null;
		this._hookedProto = null;

		Main.layoutManager.disconnectObject(this);
		global.display.disconnectObject(this);
		St.ThemeContext.get_for_stage(global.stage).disconnectObject(this);
		this._menu._dimEffect?.disconnectObject(this);
		this._restoreImmediate();

		for (const [submenu, meta] of [...this._menus.entries()]) {
			this._teardownSubmenu(submenu, meta);
		}

		this._menus.clear();
		this._placeholderConstraints.forEach(c => (c.enabled = true));

		if (this._placeholder) {
			this._placeholder.height = -1;
		}

		this._menu.disconnectObject(this);
		this._menu.box.disconnectObject(this);
		this._items.forEach(item => {
			try {
				item.disconnectObject(this);
				item.slider?.disconnectObject(this);
			} catch {}
		});
		this._items.clear();
		this._activeSubmenu = null;
		this._closingSubmenu = null;
		this._cachedGridItems = null;
	}

	_trackStyledClass(meta, actor, className) {
		if (!actor) {
			return;
		}

		let classes = meta.styled.get(actor);

		if (!classes) {
			classes = new Set();
			meta.styled.set(actor, classes);
			actor.connectObject('destroy', () => {
				meta.styled.delete(actor);
			}, this);
		}

		if (!classes.has(className)) {
			actor.add_style_class_name(className);
			classes.add(className);
		}
	}

	_hideSeparator(meta, sep) {
		if (!sep || meta.hiddenSeps.has(sep)) {
			return;
		}

		meta.hiddenSeps.add(sep);
		sep.visible = false;
		sep.connectObject('destroy', () => {
			meta.hiddenSeps.delete(sep);
		}, this);
	}

	_disconnectMetaActors(meta) {
		try {
			meta.inner?.disconnectObject(this);
		} catch {}
		try {
			meta.footerBox?.disconnectObject(this);
		} catch {}
		try {
			meta.backButton?.disconnectObject(this);
		} catch {}

		for (const actor of meta.styled.keys()) {
			try {
				actor.disconnectObject(this);
			} catch {}
		}

		for (const sep of meta.hiddenSeps) {
			try {
				sep.disconnectObject(this);
			} catch {}
		}
	}

	_teardownSubmenu(submenu, meta) {
		this._disconnectMetaActors(meta);

		try {
			submenu.actor?.disconnectObject(this);
		} catch {}

		try {
			submenu.box.remove_style_class_name('glass-qs-page');
			submenu.box.remove_style_class_name('glass-qs-compact');
			submenu.box.remove_style_class_name('glass-qs-scrollable');
			submenu.actor.remove_style_class_name('glass-qs-page-container');
			submenu.actor.clip_to_allocation = false;
		} catch {}

		if (meta.yConstraint) {
			meta.yConstraint.enabled = true;
		}

		if (meta.headerRow && meta.headerRow.get_parent()) {
			const hdr = submenu._header;

			if (hdr) {
				meta.headerRow.remove_child(hdr);
				submenu.box.insert_child_at_index(hdr, 0);
			}

			meta.headerRow.destroy();
		} else if (meta.backButton && meta.backButton.get_parent()) {
			meta.backButton.destroy();
		}

		for (const [actor, classes] of meta.styled) {
			try {
				for (const cls of classes) {
					actor.remove_style_class_name(cls);
				}
			} catch {}
		}

		meta.styled.clear();

		for (const sep of meta.hiddenSeps) {
			try {
				sep.visible = true;
			} catch {}
		}

		meta.hiddenSeps.clear();

		if (meta.scroll && meta.wrapped) {
			const parent = meta.scroll.get_parent();

			if (parent) {
				const inner = meta.inner ?? meta.scroll.get_child();

				if (inner) {
					for (const child of [...inner.get_children()]) {
						inner.remove_child(child);
						submenu.box.add_child(child);
					}
				}

				meta.scroll.destroy();
			}
		}

		if (meta.footerBox && meta.footerBox.get_parent()) {
			for (const child of [...meta.footerBox.get_children()]) {
				meta.footerBox.remove_child(child);
				submenu.box.add_child(child);
			}

			meta.footerBox.destroy();
		}

		meta.scroll = null;
		meta.inner = null;
		meta.footerBox = null;
		meta.wrapped = false;
		meta.headerRow = null;
		meta.backButton = null;
	}

	_forgetSubmenu(submenu) {
		const meta = this._menus.get(submenu);

		if (!meta) {
			return;
		}

		if (this._activeSubmenu === submenu || this._closingSubmenu === submenu) {
			this._restoreImmediate();
		}

		this._disconnectMetaActors(meta);
		try {
			submenu.actor?.disconnectObject(this);
		} catch {}
		meta.styled.clear();
		meta.hiddenSeps.clear();
		meta.scroll = null;
		meta.inner = null;
		meta.footerBox = null;
		meta.headerRow = null;
		meta.backButton = null;
		this._menus.delete(submenu);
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
					this._forgetSubmenu(item.menu);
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
			backButton.connectObject('clicked', () => submenu.close({ animate: true }), this);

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

		submenu.actor.connectObject('destroy', () => {
			this._forgetSubmenu(submenu);
		}, this);

		this._menus.set(submenu, {
			yConstraint,
			backButton,
			headerRow,
			scroll: null,
			inner: null,
			footerBox: null,
			wrapped: false,
			styled: new Map(),
			hiddenSeps: new Set(),
			lastMaxScrollCssPx: -1,
			needsScroll: null,
			compact: null,
		});
	}

	_isSectionActor(child) {
		return Boolean(
			child._delegate instanceof PopupMenu.PopupMenuSection
			|| child.has_style_class_name?.('popup-menu-section')
		);
	}

	_ensureScrollable(submenu) {
		const meta = this._menus.get(submenu);

		if (!meta || meta.scroll) {
			return;
		}

		const headerActor = meta.headerRow ?? submenu._header;
		const movable = submenu.box.get_children().filter(child => child !== headerActor);

		if (movable.length === 0) {
			return;
		}

		const descriptors = movable.map(child => {
			const isSeparator = Boolean(child.has_style_class_name?.('popup-separator-menu-item'));
			const isSection = this._isSectionActor(child);
			const isFooterCandidate = Boolean(
				child.has_style_class_name?.('popup-menu-item')
				&& !child.has_style_class_name?.('glass-qs-section-label')
				&& !isSection
				&& !isSeparator
			);

			return { isSeparator, isSection, isFooterCandidate };
		});

		const { footerIndices, hiddenSepIndices } = partitionSubmenuChildren(descriptors);
		const hiddenSepSet = new Set(hiddenSepIndices);
		const footerSet = new Set(footerIndices);

		const inner = new St.BoxLayout({
			style_class: 'glass-qs-scroll-box',
			orientation: Clutter.Orientation.VERTICAL,
			x_expand: true,
		});
		const footerBox = new St.BoxLayout({
			style_class: 'glass-qs-footer-box',
			orientation: Clutter.Orientation.VERTICAL,
			x_expand: true,
			visible: false,
		});

		for (let i = 0; i < movable.length; i++) {
			const child = movable[i];

			submenu.box.remove_child(child);

			if (footerSet.has(i)) {
				this._trackStyledClass(meta, child, 'glass-qs-footer-item');
				footerBox.add_child(child);
			} else if (hiddenSepSet.has(i)) {
				this._hideSeparator(meta, child);
				inner.add_child(child);
			} else {
				if (this._isSectionActor(child) && !child.has_style_class_name?.('glass-qs-section-card')) {
					this._trackStyledClass(meta, child, 'glass-qs-section-card');
				}

				inner.add_child(child);
			}
		}

		// Keep footerBox visible only when it actually holds footer items.
		footerBox.visible = footerBox.get_n_children() > 0;

		const scroll = new St.ScrollView({
			style_class: 'glass-qs-scroll',
			hscrollbar_policy: St.PolicyType.NEVER,
			vscrollbar_policy: St.PolicyType.NEVER,
			overlay_scrollbars: true,
			x_expand: true,
			y_expand: true,
			child: inner,
		});

		submenu.box.add_child(scroll);
		submenu.box.add_child(footerBox);

		const onContentRelayout = () => {
			if (!this._measuring && this._activeSubmenu === submenu) {
				this._scheduleSubmenuMeasure();
			}
		};

		inner.connectObject('queue-relayout', onContentRelayout, this);
		footerBox.connectObject('queue-relayout', onContentRelayout, this);

		meta.scroll = scroll;
		meta.inner = inner;
		meta.footerBox = footerBox;
		meta.wrapped = true;
		meta.lastMaxScrollCssPx = -1;
		meta.needsScroll = null;
	}

	_adoptLateChildren(submenu) {
		const meta = this._menus.get(submenu);

		if (!meta?.inner) {
			return;
		}

		const headerActor = meta.headerRow ?? submenu._header;

		for (const child of [...submenu.box.get_children()]) {
			if (child === headerActor || child === meta.scroll || child === meta.footerBox) {
				continue;
			}

			submenu.box.remove_child(child);

			if (this._isSectionActor(child) && !child.has_style_class_name?.('glass-qs-section-card')) {
				this._trackStyledClass(meta, child, 'glass-qs-section-card');
			}

			meta.inner.add_child(child);
		}
	}

	_activeWorkAreaHeight() {
		const actor = this._menu.sourceActor ?? this._menu._boxPointer;
		const idx = actor ? Main.layoutManager.findIndexForActor(actor) : -1;
		const monitorIdx = idx >= 0 ? idx : Main.layoutManager.primaryIndex;
		const workArea = monitorIdx >= 0 ? Main.layoutManager.getWorkAreaForMonitor(monitorIdx) : null;

		if (workArea?.height > 0) {
			return workArea.height;
		}

		return Main.layoutManager.primaryMonitor?.height ?? Math.round(900 * this._scale);
	}

	_verticalChrome(actor, includeMargin) {
		if (!actor) {
			return 0;
		}

		try {
			const node = actor.get_theme_node();
			let total = node.get_padding(St.Side.TOP)
				+ node.get_padding(St.Side.BOTTOM)
				+ node.get_border_width(St.Side.TOP)
				+ node.get_border_width(St.Side.BOTTOM);

			if (includeMargin) {
				total += node.get_margin(St.Side.TOP) + node.get_margin(St.Side.BOTTOM);
			}

			return total;
		} catch {
			return 0;
		}
	}

	_measureSubmenuLayout(submenu) {
		const meta = this._menus.get(submenu);

		if (!meta || !meta.scroll || !meta.inner) {
			return null;
		}

		this._measuring = true;

		try {
			const scale = this._currentScale();

			this._scale = scale;

			const workAreaHeight = this._activeWorkAreaHeight();
			const shouldCompact = (workAreaHeight / scale) <= COMPACT_WORKAREA_LOGICAL_HEIGHT;

			if (meta.compact !== shouldCompact) {
				submenu.box[shouldCompact ? 'add_style_class_name' : 'remove_style_class_name']('glass-qs-compact');
				meta.compact = shouldCompact;
			}

			const headerActor = meta.headerRow ?? submenu._header;
			const gridWidth = this._menu._grid.width || -1;
			const panelChromeHeight = this._verticalChrome(this._menu.box, true);
			const pageVerticalOverhead = this._verticalChrome(submenu.box, false);
			const headerHeight = headerActor?.visible ? headerActor.get_preferred_height(gridWidth)[1] : 0;
			const footerHeight = meta.footerBox?.visible ? meta.footerBox.get_preferred_height(gridWidth)[1] : 0;
			const contentNaturalHeight = meta.inner.get_preferred_height(gridWidth)[1];

			const layout = computeQuickPageLayout({
				workAreaHeight,
				scale,
				panelChromeHeight,
				pageVerticalOverhead,
				headerHeight,
				footerHeight,
				contentNaturalHeight,
			});

			if (meta.lastMaxScrollCssPx !== layout.maxScrollCssPx) {
				meta.scroll.style = `max-height: ${layout.maxScrollCssPx}px;`;
				meta.lastMaxScrollCssPx = layout.maxScrollCssPx;
			}

			if (meta.needsScroll !== layout.needsScroll) {
				meta.scroll.vscrollbar_policy = layout.needsScroll
					? St.PolicyType.AUTOMATIC
					: St.PolicyType.NEVER;
				submenu.box[layout.needsScroll ? 'add_style_class_name' : 'remove_style_class_name']('glass-qs-scrollable');
				meta.needsScroll = layout.needsScroll;
			}

			if (!layout.needsScroll && meta.scroll.vadjustment) {
				meta.scroll.vadjustment.value = 0;
			}

			return layout;
		} finally {
			this._measuring = false;
		}
	}

	_flowIn() {
		this._adopt();
		this._motion.flow(this.tiles(), 0, -20);
	}

	_openSubmenu(submenu, animate) {
		this._cancelPendingMeasure();

		let startH = 0;
		let switching = false;

		if (this._activeSubmenu && this._activeSubmenu !== submenu) {
			switching = true;
			startH = this._menu._grid.height > 0
				? this._menu._grid.height
				: (this._heightSpring.value || this._gridBaseH);
			this._hideSubmenuActor(this._activeSubmenu);
		} else if (this._closingSubmenu) {
			if (this._closingSubmenu !== submenu) {
				this._hideSubmenuActor(this._closingSubmenu);
			}

			startH = this._heightSpring.value > 0 ? this._heightSpring.value : this._gridBaseH;
		} else {
			this._menu._grid.height = -1;
			const gridWidth = this._menu._grid.width || -1;
			const [, natGridH] = this._menu._grid.get_preferred_height(gridWidth);

			this._gridBaseH = Math.max(120, Math.round(this._menu._grid.height > 0 ? this._menu._grid.height : natGridH));
			startH = this._gridBaseH;
		}

		const meta = this._menus.get(submenu);

		this._ensureScrollable(submenu);
		this._adoptLateChildren(submenu);

		// Always start scrolled to the top so headers like OUTPUT DEVICES are never clipped.
		if (meta?.scroll?.vadjustment) {
			meta.scroll.vadjustment.value = 0;
		}

		this._closingSubmenu = null;
		this._activeSubmenu = submenu;
		this._cachedGridItems = this._menu._grid.get_children().filter(child => child !== this._placeholder);

		// Control outer card height directly via _grid.height so subpages can both shrink and grow.
		this._placeholderConstraints.forEach(c => (c.enabled = false));

		if (this._placeholder) {
			this._placeholder.height = 0;
		}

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
		this._menu._grid.clip_to_allocation = true;
		submenu.actor.clip_to_allocation = true;

		const layout = this._measureSubmenuLayout(submenu);
		const fallbackH = Math.max(120, Math.round(submenu.box.get_preferred_height(this._menu._grid.width || -1)[1]));

		this._targetPageH = layout?.targetPageH ?? fallbackH;

		if (switching) {
			this._part.value = 1;
			this._part.target = 1;
			this._part.velocity = 0;
		} else {
			this._part.target = 1;
		}

		this._heightSpring.value = Math.max(120, startH || this._gridBaseH || this._targetPageH);
		this._heightSpring.target = this._targetPageH;
		this._heightSpring.velocity = 0;

		if (!animate || !motionAllowed()) {
			this._timeline.stop();
			this._endFg();
			this._part.settle();
			this._heightSpring.settle();
			this._apply(submenu, 1, this._targetPageH);
			this._scheduleSubmenuMeasure();
			return;
		}

		this._part.tune(perf.stiffness(PAGE_STIFFNESS), perf.damping(PAGE_DAMPING));
		this._heightSpring.tune(perf.stiffness(PAGE_STIFFNESS), perf.damping(PAGE_DAMPING));
		this._apply(submenu, this._part.value, this._heightSpring.value);

		if (!this._timeline.is_playing()) {
			this._firstFrame = true;
		}

		this._beginFg();
		this._timeline.start();
		// Converge after any style change (e.g. compact class) or async child update paints.
		this._scheduleSubmenuMeasure();
	}

	_closeSubmenu(submenu, animate) {
		this._cancelPendingMeasure();

		if (this._activeSubmenu !== submenu && this._closingSubmenu !== submenu) {
			this._finishClose(submenu);
			return;
		}

		this._activeSubmenu = null;
		this._closingSubmenu = submenu;
		this._part.target = 0;
		this._heightSpring.target = this._gridBaseH > 0 ? this._gridBaseH : this._heightSpring.value;

		if (!animate || !motionAllowed()) {
			this._timeline.stop();
			this._endFg();
			this._part.settle();
			this._heightSpring.settle();
			this._finishClose(submenu);
			return;
		}

		this._part.tune(perf.stiffness(PAGE_STIFFNESS), perf.damping(PAGE_DAMPING));
		this._heightSpring.tune(perf.stiffness(PAGE_STIFFNESS), perf.damping(PAGE_DAMPING));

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
		this._heightSpring.step(dt);

		const submenu = this._activeSubmenu ?? this._closingSubmenu;

		if (!submenu) {
			this._timeline.stop();
			this._endFg();
			return;
		}

		if (this._closingSubmenu) {
			const hRest = Math.abs(this._heightSpring.value - this._heightSpring.target) < 2
				|| this._heightSpring.rests(1);

			if (this._part.value < 0.02 && hRest) {
				this._timeline.stop();
				this._endFg();
				this._part.settle();
				this._heightSpring.settle();
				this._finishClose(this._closingSubmenu);
				return;
			}
		}

		const partRest = this._part.rests(0.002 * perf.restScale());
		const heightRest = this._heightSpring.rests(0.5 * perf.restScale());

		if (!this._closingSubmenu && partRest && heightRest) {
			this._timeline.stop();
			this._endFg();
			this._part.tune(perf.stiffness(PAGE_STIFFNESS), perf.damping(PAGE_DAMPING));
			this._heightSpring.tune(perf.stiffness(PAGE_STIFFNESS), perf.damping(PAGE_DAMPING));
			this._heightSpring.settle();
			this._apply(submenu, this._part.value, this._targetPageH);
			return;
		}

		this._part.tune(perf.stiffness(PAGE_STIFFNESS), perf.damping(PAGE_DAMPING));
		this._heightSpring.tune(perf.stiffness(PAGE_STIFFNESS), perf.damping(PAGE_DAMPING));
		this._apply(submenu, this._part.value, this._heightSpring.value);
	}

	_apply(submenu, part, height) {
		const p = Math.clamp(part, 0, 1);
		const gridOpacity = Math.round(255 * (1 - p));
		const gridShift = -18 * this._scale * p;

		for (const child of this._gridItems()) {
			child.opacity = gridOpacity;
			child.translation_x = gridShift;
		}

		submenu.box.opacity = Math.round(255 * p);
		submenu.box.translation_x = 22 * this._scale * (1 - p);

		if (Number.isFinite(height) && height > 0) {
			const h = Math.max(1, Math.round(height));

			this._menu._grid.height = h;
			submenu.actor.height = h;
		}
	}

	_hideSubmenuActor(submenu) {
		const meta = this._menus.get(submenu);

		try {
			submenu.box.opacity = 255;
			submenu.box.translation_x = 0;
			submenu.actor.height = 0;
			submenu.actor.clip_to_allocation = false;
			submenu.actor.hide();
			submenu.emit('menu-closed');
		} catch {}

		if (meta?.yConstraint) {
			meta.yConstraint.enabled = true;
		}
	}

	_finishClose(submenu) {
		this._cancelPendingMeasure();
		this._hideSubmenuActor(submenu);

		if (this._closingSubmenu === submenu) {
			this._closingSubmenu = null;
		}

		if (this._activeSubmenu === submenu) {
			this._activeSubmenu = null;
		}

		this._menu.box.remove_style_class_name('glass-qs-drilled');
		this._menu._grid.reactive = true;
		this._menu._grid.height = -1;
		this._menu._grid.clip_to_allocation = false;

		if (this._placeholder) {
			this._placeholder.height = 0;
		}

		for (const child of this._gridItems()) {
			child.opacity = 255;
			child.translation_x = 0;
		}

		this._cachedGridItems = null;
		this._gridBaseH = 0;
		this._targetPageH = 0;
	}

	_restoreImmediate() {
		this._cancelPendingMeasure();
		this._timeline?.stop();
		this._endFg();
		this._part.value = 0;
		this._part.target = 0;
		this._part.velocity = 0;
		this._heightSpring.value = 0;
		this._heightSpring.target = 0;
		this._heightSpring.velocity = 0;

		const current = this._activeSubmenu ?? this._closingSubmenu;

		if (current) {
			this._finishClose(current);
		} else {
			this._menu.box.remove_style_class_name('glass-qs-drilled');
			this._menu._grid.reactive = true;
			this._menu._grid.height = -1;
			this._menu._grid.clip_to_allocation = false;

			if (this._placeholder) {
				this._placeholder.height = 0;
			}

			for (const child of this._gridItems()) {
				child.opacity = 255;
				child.translation_x = 0;
			}

			this._cachedGridItems = null;
			this._gridBaseH = 0;
			this._targetPageH = 0;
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
