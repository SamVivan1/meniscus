// What plays music right now. The Shell already keeps a list of players for the calendar, and this one builds on it.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const PATH = '/org/mpris/MediaPlayer2';
const PLAYER = 'org.mpris.MediaPlayer2.Player';
const PROPERTIES = 'org.freedesktop.DBus.Properties';
// Repeats whichever player was used last.
const REPEATER = 'org.mpris.MediaPlayer2.playerctld';

const LOOPS = ['None', 'Playlist', 'Track'];

const now = () => GLib.get_monotonic_time() / 1e6;
const text = value => typeof value === 'string' ? value : '';

export class Players {
	/**
	 * @param {() => void} onChange
	 * @param {(player: MprisPlayer) => boolean} allowed
	 */
	constructor(onChange, allowed = () => true) {
		this._onChange = onChange;
		this._allowed = allowed;
		this._cancellable = new Gio.Cancellable();
		// player -> what of it is watched, and whether it was playing
		this._watched = new Map();
		this._current = null;
		this._start = { at: 0, since: now(), rate: 0, track: '' };
		this._source = Main.panel.statusArea.dateMenu._messageList._messageView._mediaSource;
		this._source.connectObject(
			'player-added', (_source, player) => this._add(player),
			'player-removed', (_source, player) => this._remove(player),
			this);
		this._source.players.forEach(player => this._add(player));
	}

	destroy() {
		this._onChange = () => {};
		this._cancellable.cancel();
		this._source.disconnectObject(this);
		[...this._watched.keys()].forEach(player => this._unwatch(player));
		this._current = null;
	}

	/** Those with something to play. */
	get list() {
		return [...this._watched.keys()]
			// A player that quits loses its proxy a little before the Shell says that it is gone.
			.filter(player => player._playerProxy && player.status !== 'Stopped' && this._watched.get(player).allowed);
	}

	/** The one that was chosen or that started last. */
	get current() {
		const { list } = this;

		return list.find(player => player === this._current)
			?? list.find(player => player.status === 'Playing') ?? list[0] ?? null;
	}

	get playing() {
		return this.current?.status === 'Playing';
	}

	get name() {
		return this.current?.source.title ?? '';
	}

	/** What is on, with every field checked: players send all sorts of things. */
	get track() {
		const { current } = this;
		const data = current ? this._read('Metadata') ?? {} : {};
		const length = Number(data['mpris:length'] ?? 0) / 1e6;

		return {
			id: text(data['mpris:trackid']),
			title: text(data['xesam:title']) || this.name,
			artist: [data['xesam:artist']].flat().filter(text).join(', '),
			album: text(data['xesam:album']),
			cover: text(data['mpris:artUrl']),
			url: text(data['xesam:url']),
			lyrics: text(data['xesam:asText']),
			length: length > 0 ? length : 0,
		};
	}

	/** Changes with every other track. */
	get key() {
		const { id, title, artist, length } = this.track;

		return [this.current?._busName, id, title, artist, length].join('\n');
	}

	get canSeek() {
		return this.track.length > 0 && (this._read('CanSeek') ?? false);
	}

	/** @returns {boolean | undefined} undefined for a player that cannot */
	get shuffle() {
		return this._read('Shuffle');
	}

	/** @returns {string | undefined} None, Playlist or Track, and undefined for a player that cannot */
	get loop() {
		return this._read('LoopStatus');
	}

	choose(player) {
		this._current = player;
		this._changed();
	}

	toggleShuffle() {
		this._write('Shuffle', new GLib.Variant('b', !this.shuffle));
	}

	cycleLoop() {
		this._write('LoopStatus', new GLib.Variant('s', LOOPS[(LOOPS.indexOf(this.loop) + 1) % LOOPS.length]));
	}

	/** In seconds. Players do not say when it changes, so this counts along from their last answer. */
	get position() {
		const { at, since, rate } = this._start;
		const reached = at + (now() - since) * rate;
		const { length } = this.track;

		return Math.max(0, length ? Math.min(reached, length) : reached);
	}

	/** Asks the player where it is. */
	askPosition() {
		const { current } = this;

		if (!current) {
			return;
		}

		this._call(current, PROPERTIES, 'Get', new GLib.Variant('(ss)', [PLAYER, 'Position']), reply => {
			if (current === this.current) {
				this._setPosition(Number(reply.recursiveUnpack()[0]) / 1e6);
			}
		});
	}

	seek(seconds) {
		const { current, track } = this;

		if (!current) {
			return;
		}

		const micro = value => Math.round(value * 1e6);

		// Some give the track no id, or one that D-Bus does not take.
		if (track.id && GLib.Variant.is_object_path(track.id)) {
			this._call(current, PLAYER, 'SetPosition', new GLib.Variant('(ox)', [track.id, micro(seconds)]));
		} else {
			this._call(current, PLAYER, 'Seek', new GLib.Variant('(x)', [micro(seconds - this.position)]));
		}

		this._setPosition(seconds);
	}

	_setPosition(at) {
		this._start = {
			at: Number.isFinite(at) ? at : 0,
			since: now(),
			rate: this.playing ? this._read('Rate') || 1 : 0,
			track: this.key,
		};
	}

	_add(player) {
		if (this._watched.has(player) || player._busName === REPEATER) {
			return;
		}

		const proxy = player._playerProxy;

		this._watched.set(player, { proxy, playing: false, allowed: false });
		player.connectObject('changed', () => this._follow(player), this);
		proxy.connectObject('g-signal', (_proxy, _sender, name, parameters) => {
			if (name === 'Seeked' && player === this.current) {
				this._setPosition(Number(parameters.recursiveUnpack()[0]) / 1e6);
				this._onChange();
			}
		}, this);
		this._follow(player);
	}

	_remove(player) {
		if (this._watched.has(player)) {
			this._unwatch(player);
			this._changed();
		}
	}

	_unwatch(player) {
		player.disconnectObject(this);
		this._watched.get(player).proxy.disconnectObject(this);
		this._watched.delete(player);

		if (this._current === player) {
			this._current = null;
		}
	}

	_follow(player) {
		const watched = this._watched.get(player);
		const playing = player.status === 'Playing';

		// Whoever starts takes over.
		if (playing && !watched.playing) {
			this._current = player;
		}

		watched.playing = playing;
		watched.allowed = this._allowed(player);
		this._changed();
	}

	_changed() {
		this._setPosition(this._start.track === this.key ? this.position : 0);
		this.askPosition();
		this._onChange();
	}

	_read(name) {
		return this.current?._playerProxy.get_cached_property(name)?.recursiveUnpack();
	}

	_write(name, value) {
		const { current } = this;

		if (current) {
			this._call(current, PROPERTIES, 'Set', new GLib.Variant('(ssv)', [PLAYER, name, value]));
		}
	}

	_call(player, iface, method, parameters, done = () => {}) {
		Gio.DBus.session.call(player._busName, PATH, iface, method, parameters, null, Gio.DBusCallFlags.NO_AUTO_START, 5000,
			this._cancellable, (bus, result) => {
				try {
					done(bus.call_finish(result));
				} catch (error) {
					// Gone meanwhile, or it cannot do this after all.
					console.debug(`glass-surfaces: ${player._busName}: ${method}: ${error.message}`);
				}
			});
	}
}
