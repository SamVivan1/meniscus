import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Background from 'resource:///org/gnome/shell/ui/background.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { ambientView } from './ambient.js';

const PANEL_RADIUS = 24;

function blurEffect(radius, brightness) {
	const { scale_factor: scale } = St.ThemeContext.get_for_stage(global.stage);

	return new Shell.BlurEffect({ mode: Shell.BlurMode.ACTOR, radius: radius * scale, brightness });
}

/** The wallpaper of every monitor, blurred and dimmed. As large as the screen, so it can be cloned. */
export const BlurredWallpaper = GObject.registerClass(
	class GlassSurfacesWallpaper extends Clutter.Actor {
		_init(radius, brightness) {
			super._init({ width: global.screen_width, height: global.screen_height });

			this._managers = Main.layoutManager.monitors.map(({ index, x, y, width, height }) => {
				const container = new Clutter.Actor({ x, y, width, height, clip_to_allocation: true });

				if (radius > 0 || brightness < 1) {
					container.add_effect(blurEffect(radius, brightness));
				}

				this.add_child(container);
				const manager = new Background.BackgroundManager({ container, monitorIndex: index, controlPosition: false });
				ambientView.attach(container, { monitorIndex: index, width, height });
				return manager;
			});
			this.connect('destroy', () => this._managers.forEach(manager => manager.destroy()));
		}
	}
);

/** Blurs what is behind the top bar. Fades out with the overview, which is blurred already. */
export const PanelBlur = GObject.registerClass(
	class GlassSurfacesPanelBlur extends Clutter.Actor {
		_init(frugalBackdrop = null) {
			super._init({ clip_to_allocation: true });

			// Taller than the bar, so its lower edge blends with what is below it.
			const margin = PANEL_RADIUS * St.ThemeContext.get_for_stage(global.stage).scale_factor;
			const { panelBox } = Main.layoutManager;
			const { _stateAdjustment: overview } = Main.overview._overview.controls;
			const bind = (coordinate, offset = 0) => new Clutter.BindConstraint({ source: panelBox, coordinate, offset });

			const frost = new Clutter.Actor({ y: -margin, clip_to_allocation: true });

			frost.add_constraint(bind(Clutter.BindCoordinate.WIDTH));
			frost.add_constraint(bind(Clutter.BindCoordinate.HEIGHT, margin * 2));
			const effect = frugalBackdrop ? null : blurEffect(PANEL_RADIUS, 1);

			if (effect) {
				frost.add_effect(effect);
			}

			// Windows move all the time; that must not lay out the bar again.
			const backdrop = new Clutter.Actor();

			backdrop.set_no_layout(true);
			backdrop.add_child(new Clutter.Clone({
				source: frugalBackdrop ?? global.window_group, width: global.screen_width, height: global.screen_height,
			}));
			frost.add_child(backdrop);
			this.add_child(frost);

			let lastTx = NaN;
			let lastTy = NaN;
			const place = () => {
				const tx = -panelBox.allocation.x1;
				const ty = margin - panelBox.allocation.y1;

				if (tx !== lastTx) {
					lastTx = tx;
					backdrop.translation_x = tx;
				}

				if (ty !== lastTy) {
					lastTy = ty;
					backdrop.translation_y = ty;
				}
			};
			const fade = () => {
				const alpha = 1 - Math.min(overview.value, 1);
				const active = alpha > 0.001;

				this.opacity = Math.round(255 * alpha);
				this.visible = active;

				if (effect) {
					effect.enabled = active;
				}
			};

			panelBox.connectObject('notify::allocation', place, this);
			overview.connectObject('notify::value', fade, this);
			place();
			fade();
		}

		// Never makes the bar any bigger.
		vfunc_get_preferred_width() {
			return [0, 0];
		}

		vfunc_get_preferred_height() {
			return [0, 0];
		}

		// All of the bar, whatever slot the box hands out.
		vfunc_allocate(_box) {
			const { allocation } = Main.layoutManager.panelBox;

			super.vfunc_allocate(new Clutter.ActorBox({
				x1: 0, y1: 0, x2: allocation.get_width(), y2: allocation.get_height(),
			}));
		}
	}
);
