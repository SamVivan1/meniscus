// Finds the lyrics of a track: from the player, next to its file, or online for who turned that on.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup';

import { parseLyrics } from './lrc.js';

const SERVICE = 'https://lrclib.net/api/get';
const DECODER = new TextDecoder();
let session = null;

Gio._promisify(Gio.File.prototype, 'load_contents_async');
Gio._promisify(Soup.Session.prototype, 'send_and_read_async');

const decode = bytes => DECODER.decode(bytes);

async function besideFile(url, cancellable) {
	if (!url.startsWith('file://')) {
		return '';
	}

	try {
		const [contents] = await Gio.File.new_for_uri(url.replace(/\.[^./]+$/, '.lrc')).load_contents_async(cancellable);

		return decode(contents);
	} catch {
		return '';
	}
}

async function online({ title, artist, album, length }, cancellable) {
	if (!title || !artist) {
		return '';
	}

	const query = {
		track_name: title, artist_name: artist,
		...album && { album_name: album }, ...length && { duration: String(Math.round(length)) },
	};
	const message = Soup.Message.new_from_encoded_form('GET', SERVICE, Soup.form_encode_hash(query));

	session ??= new Soup.Session({ user_agent: 'glass-surfaces', timeout: 10 });

	const bytes = await session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, cancellable);

	if (message.status_code !== Soup.Status.OK) {
		return '';
	}

	const { syncedLyrics, plainLyrics } = JSON.parse(decode(bytes.toArray()));

	return syncedLyrics || plainLyrics || '';
}

/**
 * @param {object} track see Players.track
 * @param {boolean} ask whether the internet may be asked
 * @param {Gio.Cancellable} cancellable
 * @returns {Promise<{time: number | null, text: string}[]>} empty when there are none
 */
export async function findLyrics(track, ask, cancellable) {
	return parseLyrics(track.lyrics || await besideFile(track.url, cancellable)
		|| (ask ? await online(track, cancellable) : ''));
}
