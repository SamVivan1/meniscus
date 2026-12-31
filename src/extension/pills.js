// The pills of glass that everything in the top bar sits in.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { Spring } from './liquid.js';
import { motionAllowed } from './motion.js';
import { BLUR_RADIUS, GlassSheet, LENS_MARGIN, getFrugalBackdrop } from './pane.js';
import { mergePillRects } from './panelToolsData.js';
import { perf } from './perf.js';

// shortcut: a bar with more items than this leaves the last ones without a pill, raise it if anyone has that many.
const MOST = 24;

// How much wider a pill gets below the pointer.
const SWELL = 5;

/**
 * One sheet of glass for all pills, as wide as the top bar. A pane for each of them would draw all windows once more
 * for each of them.
 */
export const PanelGlass = GObject.registerClass(
	class GlassSurfacesPanelGlass extends GlassSheet {
		_init() {
			const ultra = perf.ultraLight();
			const frugal = perf.frugalGlass() && Boolean(getFrugalBackdrop());

			super._init(LENS_MARGIN, BLUR_RADIUS, {}, MOST, { frugal, ultra });
			this._addWindows();

			if (this._ultraSheet) {
				Main.panel.add_style_class_name('glass-panel-ultra');
			}
			// button -> how much its pill has swollen
			this._swells = new Map();
			this._rims = new WeakMap();
			this._pillsBuffer = new Array(MOST * 4).fill(0);
			this._boxes = [Main.panel._leftBox, Main.panel._centerBox, Main.panel._rightBox];

			for (const box of this._boxes) {
				box.connectObject(
					'child-added', (_box, container) => this._watch(container),
					'child-removed', (_box, container) => this._forget(container),
					'notify::allocation', () => this._queueDraw(),
					this);
				box.get_children().forEach(container => this._watch(container));
			}

			this._clockTarget = null;
			this._clockBox = null;
			this._dark = false;
			Main.panel.connectObject('style-changed', () => {
				this._syncTheme();
				this._queueDraw();
			}, this);
			this._bindClock();
			this.connect('notify::allocation', () => this._queueDraw());
			this.connect('notify::mapped', () => {
				if (this.mapped) {
					this._syncTheme();
					this._queueDraw();
				}
			});
			this.connect('destroy', () => {
				this._timeline?.stop();
				Main.panel.remove_style_class_name('glass-panel-ultra');
				Main.panel.remove_style_class_name('glass-panel-light');
				Main.panel.disconnectObject(this);
				this._clockTarget?.disconnectObject(this);
				this._clockBox?.disconnectObject(this);

				if (Main.panel.statusArea.dateMenu) {
					delete Main.panel.statusArea.dateMenu._glassPillsRedraw;
				}

				if (this._drawLaterId) {
					global.compositor.get_laters().remove(this._drawLaterId);
					this._drawLaterId = 0;
				}
			});
		}

		_syncTheme() {
			const themeActor = this._clock ?? Main.panel;

			if (!themeActor?.get_stage()) {
				return;
			}

			const { red, green, blue } = themeActor.get_theme_node().get_foreground_color();

			this._dark = 0.2126 * red + 0.7152 * green + 0.0722 * blue > 127;

			if (this._ultraSheet) {
				if (this._dark) {
					Main.panel.remove_style_class_name('glass-panel-light');
				} else {
					Main.panel.add_style_class_name('glass-panel-light');
				}
			}
		}

		_bindClock() {
			const { dateMenu } = Main.panel.statusArea;

			if (dateMenu) {
				dateMenu._glassPillsRedraw = () => this._queueDraw();
			}

			const next = this._clock;

			if (next === this._clockTarget) {
				return;
			}

			this._clockTarget?.disconnectObject(this);
			this._clockTarget = next;
			// Its text turns white in the overview, whichever style is on.
			this._clockTarget?.connectObject(
				'style-changed', () => {
					this._rims.delete(this._clockTarget);
					this._syncTheme();
					this._queueDraw();
				},
				'notify::allocation', () => this._queueDraw(),
				'notify::opacity', () => this._queueDraw(),
				this);
			this._syncTheme();
			this._queueDraw();
		}

		_queueDraw() {
			this._drawLaterId ||= global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
				this._drawLaterId = 0;
				this._draw();
				return GLib.SOURCE_REMOVE;
			});
		}

		get _clock() {
			const { dateMenu } = Main.panel.statusArea;

			return dateMenu?._glassIslandPill ?? dateMenu?._clockDisplay;
		}

		// Never makes the bar any bigger: all of it, whatever slot the box hands out.
		vfunc_allocate(_box) {
			const { allocation } = Main.layoutManager.panelBox;

			super.vfunc_allocate(new Clutter.ActorBox({
				x1: 0, y1: 0, x2: allocation.get_width(), y2: allocation.get_height(),
			}));
		}

		_watch(container) {
			const button = container.get_first_child();
			const draw = () => this._queueDraw();

			this._forget(container);
			container.connectObject('notify::allocation', draw, 'notify::visible', draw, this);

			if (!button?.has_style_class_name?.('panel-button')) {
				return;
			}

			this._swells.set(button, new Spring(0, 420, 0.45));
			button.connectObject(
				'style-changed', () => {
					this._rims.delete(button);
					draw();
				},
				'notify::allocation', draw,
				'notify::visible', draw,
				// What is pressed gives and swings back, see kinetic.js, and takes its glass along.
				'notify::scale-x', draw,
				'notify::scale-y', draw,
				'notify::translation-x', draw,
				'notify::translation-y', draw,
				'notify::hover', () => this._swell(button),
				'destroy', () => {
					this._swells.delete(button);
					this._rims.delete(button);
				},
				this);

			if (button.has_style_class_name('clock-display')) {
				this._clockBox?.disconnectObject(this);
				this._clockBox = button.get_first_child();
				this._clockBox?.connectObject(
					'child-added', () => this._bindClock(),
					'child-removed', () => this._bindClock(),
					this);
				this._bindClock();
			}
		}

		_forget(container) {
			const first = container.get_first_child();

			if (first?.has_style_class_name?.('clock-display')) {
				this._clockBox?.disconnectObject(this);
				this._clockBox = null;
				this._clockTarget?.disconnectObject(this);
				this._clockTarget = null;
				delete first._glassPillsRedraw;
			}

			for (const actor of [container, first]) {
				actor?.disconnectObject(this);
				this._swells.delete(actor);
			}
		}

		_swell(button) {
			const swell = this._swells.get(button);

			if (!motionAllowed() || !perf.allowHoverSwell() || this._ultraSheet) {
				return;
			}

			swell.target = button.hover ? SWELL * this._scale : 0;

			if (!this._timeline) {
				this._timeline = new Clutter.Timeline({ actor: this, duration: 1000, repeat_count: -1 });
				this._timeline.connect('new-frame', () => this._tick(this._timeline.get_delta() / 1000));
			}

			this._timeline.start();
		}

		_tick(seconds) {
			perf.sample(seconds);

			let resting = true;

			const restEpsilon = 0.05 * perf.restScale();

			for (const swell of this._swells.values()) {
				swell.step(seconds);

				if (!swell.rests(restEpsilon)) {
					resting = false;
				}
			}

			if (resting) {
				this._timeline.stop();
			}

			this._draw();
		}

		/** Middle and half the size of the pill of a button, from the corner of the top bar. */
		_pill(button, swell) {
			const result = [0, 0, 0, 0];

			return this._writePill(button, swell, result, 0) >= 0 ? result : null;
		}

		_writePill(button, swell, out, offset) {
			// The unified expanded Dynamic Island replaces this pill pixel-for-pixel while open.
			const isClock = button.has_style_class_name('clock-display');

			if (isClock && Main.panel.statusArea.dateMenu?._glassIslandExpanded) {
				return -1;
			}

			// The clock has room beside it for the sign of new messages.
			const target = isClock ? this._clock : button;
			let rim = this._rims.get(target);

			if (rim === undefined) {
				rim = target.get_theme_node().get_border_width(St.Side.TOP);
				this._rims.set(target, rim);
			}

			const { allocation } = target;
			const width = allocation.get_width() - 2 * rim;
			const height = allocation.get_height() - 2 * rim;
			let x = width / 2 + rim;
			let y = height / 2 + rim;

			for (let actor = target; actor && actor !== this.get_parent(); actor = actor.get_parent()) {
				if (!actor.visible) {
					return -1;
				}

				x += actor.allocation.x1;
				y += actor.allocation.y1;
			}

			// An item that has shrunk to nothing.
			if (width < height * 0.65) {
				return -1;
			}

			const halfH = (height * button.scale_y + swell / 2) / 2;

			out[offset] = x + button.translation_x;
			out[offset + 1] = y + button.translation_y;
			out[offset + 2] = (width * button.scale_x + swell) / 2;
			out[offset + 3] = halfH;

			return halfH;
		}

		/** Untranslated pill bounds [x1, y1, x2, y2] of a panel button in top bar coordinates. */
		_buttonRect(button) {
			if (!button?.visible) {
				return null;
			}

			let rim = this._rims.get(button);

			if (rim === undefined) {
				rim = button.get_theme_node().get_border_width(St.Side.TOP);
				this._rims.set(button, rim);
			}

			const { allocation } = button;
			const width = allocation.get_width() - 2 * rim;
			const height = allocation.get_height() - 2 * rim;

			if (width < height * 0.65) {
				return null;
			}

			let x1 = rim;
			let y1 = rim;

			for (let actor = button; actor && actor !== this.get_parent(); actor = actor.get_parent()) {
				if (!actor.visible) {
					return null;
				}

				x1 += actor.allocation.x1;
				y1 += actor.allocation.y1;
			}

			return { x1, y1, x2: x1 + width, y2: y1 + height };
		}

		_draw() {
			if (this._drawLaterId) {
				global.compositor.get_laters().remove(this._drawLaterId);
				this._drawLaterId = 0;
			}

			if (this._ultraSheet) {
				return;
			}

			// Its parent is still being taken apart, or it has not been laid out yet.
			if (!this.get_parent() || !this.has_allocation() || !this.get_stage() || !this.mapped || !this.visible) {
				return;
			}

			const buffer = this._pillsBuffer;
			let count = 0;
			let radius = Infinity;

			// Bartender merges its chevron button and contiguous revealed items into one single pill.
			const bartender = Main.panel.statusArea.dateMenu?._glassBartenderPill;
			const skipButtons = new Set();
			let unifiedBartender = null;

			if (bartender?.active && bartender.anchorButton && bartender.items?.length) {
				const anchorRect = this._buttonRect(bartender.anchorButton);

				if (anchorRect) {
					const itemRects = [];
					let maxSwell = this._swells.get(bartender.anchorButton)?.value ?? 0;

					for (const container of bartender.items) {
						const btn = container?.get_first_child?.();

						if (!btn) {
							continue;
						}

						const rect = this._buttonRect(btn);

						if (rect) {
							itemRects.push(rect);
							skipButtons.add(btn);
							maxSwell = Math.max(maxSwell, this._swells.get(btn)?.value ?? 0);
						}
					}

					if (itemRects.length > 0) {
						skipButtons.add(bartender.anchorButton);
						const merged = mergePillRects(anchorRect, itemRects, bartender.progress);

						unifiedBartender = {
							centerX: merged.centerX,
							centerY: merged.centerY,
							halfW: merged.halfW + maxSwell / 2,
							halfH: merged.halfH + maxSwell / 4,
						};
					}
				}
			}

			if (unifiedBartender && count < MOST) {
				buffer[count * 4] = unifiedBartender.centerX;
				buffer[count * 4 + 1] = unifiedBartender.centerY;
				buffer[count * 4 + 2] = unifiedBartender.halfW;
				buffer[count * 4 + 3] = unifiedBartender.halfH;

				if (unifiedBartender.halfH < radius) {
					radius = unifiedBartender.halfH;
				}

				count++;
			}

			for (const [button, swell] of this._swells) {
				if (count >= MOST) {
					break;
				}

				if (skipButtons.has(button)) {
					continue;
				}

				const halfH = this._writePill(button, swell.value, buffer, count * 4);

				if (halfH >= 0) {
					if ((buffer[count * 4 + 2] >= halfH || radius === Infinity) && halfH < radius) {
						radius = halfH;
					}

					count++;
				}
			}

			for (let i = count * 4; i < MOST * 4; i++) {
				buffer[i] = 0;
			}

			const { x1, y1 } = this.get_parent().allocation;

			this.pillCount = count;
			this._radius = radius;
			this._look(x1, y1, this.allocation.get_width(), this.allocation.get_height(), {
				pills: buffer,
				glass_shadow: 0.22,
			});
		}
	}
);
