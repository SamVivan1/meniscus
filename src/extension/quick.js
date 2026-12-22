// The part of the kinetic motion that only Quick Settings has: toggles, sliders and submenus.
import St from 'gi://St';

import { middle, rowsOf } from './kinetic.js';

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

		menu.connectObject('open-state-changed', (_menu, open) => open ? this._flowIn() : motion.release(), this);
		// The Shell places the submenus by the grid, and gets it wrong while the panel is still swelling.
		menu.box.connectObject('notify::scale-y', () => {
			if (menu.box.scale_x === 1 && menu.box.scale_y === 1) {
				menu._grid.notify('x');
				menu._grid.notify('y');
			}
		}, this);
	}

	destroy() {
		this._menu.disconnectObject(this);
		this._menu.box.disconnectObject(this);
		this._items.forEach(item => {
			item.disconnectObject(this);
			item.slider?.disconnectObject(this);
			item.menu?.disconnectObject(this);
			item.menu?.box.disconnectObject(this);
		});
		this._items.clear();
	}

	owns(box) {
		return box === this._menu.box;
	}

	/** The toggle, slider or round button that `actor` is part of. */
	tileOf(actor) {
		if (!this._menu.isOpen) {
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

	// Items come and go with the hardware, so new ones are looked for whenever the panel opens.
	_adopt() {
		for (const item of this._menu._grid.get_children()) {
			if (!(item instanceof St.Widget) || this._items.has(item)) {
				continue;
			}

			this._items.add(item);
			item.connectObject('destroy', () => this._items.delete(item), this);

			if (item.slider) {
				let last = item.slider.value;

				item.slider.connectObject('notify::value', slider => {
					this._slide(item, (slider.value - last) * slider.width);
					last = slider.value;
				}, this);
			} else if (item instanceof St.Button) {
				item.connectObject('notify::checked', () => {
					if (item.mapped) {
						this._motion.jelly(item)?.push(120 * this._scale, 90 * this._scale);
						this._motion.ripple(item, 170, this.tiles());
					}
				}, this);
			}

			if (item.menu) {
				item.menu.connectObject('open-state-changed', (_menu, open) => this._unfold(item, open), this);
			}
		}
	}

	_flowIn() {
		this._adopt();
		this._motion.flow(this.tiles(), 0, -34);
	}

	/** A submenu drops out of its toggle and takes along what is below. */
	_unfold(item, open) {
		const { box } = item.menu;

		this._motion.shoveBelow(item, this.tiles(), open ? 420 : -420);
		this._motion.jelly(item)?.push(-60 * this._scale, 60 * this._scale);
		box.disconnectObject(this);

		if (open) {
			// The Shell makes room first and shows the menu afterwards.
			box.connectObject('notify::opacity', () => {
				if (box.opacity) {
					box.disconnectObject(this);
					this._motion.jelly(box)?.spring(-8 * this._scale, -12 * this._scale);
					this._motion.flow([box], 0, -24);
					this._motion.flow(rowsOf(box), 0, -20);
				}
			}, this);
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
