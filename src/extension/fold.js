// Something in the top bar that gives way when there is no room.
//
// This is all it takes to never overflow: the Shell gives every item between its smallest and its natural width.
// What must stay whole, such as the system icons, has the same for both.
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import { Spring } from './liquid.js';
import { motionAllowed } from './motion.js';

export const Fold = GObject.registerClass(
	class GlassSurfacesFold extends St.Widget {
		/**
		 * @param {Clutter.Actor} child
		 * @param {number} least narrower than this it is not worth showing; Infinity when it must be whole
		 * @param {boolean} open
		 */
		_init(child, least, open = true) {
			super._init({ clip_to_allocation: true, y_expand: true });
			this._child = child;
			this._least = least * St.ThemeContext.get_for_stage(global.stage).scale_factor;
			this._part = new Spring(open ? 1 : 0, 320, 0.7);
			this.add_child(child);
			this.connect('destroy', () => this._timeline?.stop());
		}

		setOpen(open) {
			this._part.target = open ? 1 : 0;

			if (motionAllowed() && this.mapped) {
				// It finds its clock through the stage, so not before this is in there.
				this._timeline ??= this._createTimeline();
				this._timeline.start();
			} else {
				this._timeline?.stop();
				this._part.settle();
				this.queue_relayout();
			}
		}

		_createTimeline() {
			const timeline = new Clutter.Timeline({ actor: this, duration: 1000, repeat_count: -1 });

			timeline.connect('new-frame', () => {
				this._part.step(timeline.get_delta() / 1000);

				if (this._part.rests(0.002)) {
					timeline.stop();
				}

				this.queue_relayout();
			});

			return timeline;
		}

		_wanted() {
			return Math.max(0, Math.round(this._child.get_preferred_width(-1)[1] * this._part.value));
		}

		vfunc_get_preferred_width(_forHeight) {
			return [0, this._wanted()];
		}

		vfunc_get_preferred_height(_forWidth) {
			return this._child.get_preferred_height(-1);
		}

		vfunc_allocate(box) {
			this.set_allocation(box);

			const width = box.get_width();
			const whole = this._child.get_preferred_width(-1)[1];

			// Rounding may take a pixel.
			this._child.opacity = width > 0 && width + 1 >= Math.min(this._least, this._wanted()) ? 255 : 0;
			this._child.allocate(new Clutter.ActorBox({
				x1: 0, y1: 0, x2: this._least === Infinity ? whole : Math.min(width, whole), y2: box.get_height(),
			}));
		}
	}
);
