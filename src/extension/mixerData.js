// Pure filtering, labeling, normalization, and sorting helpers for Per-App Volume Mixer.
// Free of any gi:// imports so Node can unit-test it directly.

export const MAX_MIXER_STREAMS = 12;

export const SKIPPED_STREAM_APPS = new Set([
	'org.gnome.VolumeControl',
	'org.PulseAudio.pavucontrol',
	'pw-record',
	'libcanberra',
	'speech-dispatcher',
]);

/** Returns true when a sink input should appear in the per-app volume mixer. */
export function shouldIncludeStream({ appId = '', name = '', description = '', isEvent = false } = {}) {
	if (isEvent) {
		return false;
	}

	const cleanApp = String(appId ?? '').trim();
	const cleanName = String(name ?? '').trim();
	const cleanDesc = String(description ?? '').trim();

	if (SKIPPED_STREAM_APPS.has(cleanApp) || SKIPPED_STREAM_APPS.has(cleanName)) {
		return false;
	}

	if (!cleanApp && !cleanName && !cleanDesc) {
		return false;
	}

	const lower = `${cleanApp} ${cleanName} ${cleanDesc}`.toLowerCase();

	if (lower.includes('meniscus') || lower.includes('audio-test')) {
		return false;
	}

	return true;
}

/** Chooses the cleanest short display name for an audio stream. */
export function streamDisplayName({ name = '', description = '', appId = '' } = {}) {
	const raw = String(name || description || appId || 'App').trim();
	const pretty = raw.includes('.') && raw === appId ? raw.split('.').pop() : raw;

	return pretty.slice(0, 42);
}

/** Clamps a raw mixer volume ratio into [0, 1]. */
export function normalizeStreamVolume(volume, maxNorm) {
	if (!Number.isFinite(volume) || !Number.isFinite(maxNorm) || maxNorm <= 0) {
		return 0;
	}

	return Math.max(0, Math.min(1, volume / maxNorm));
}

/** Sorts active streams (unmuted first, then alphabetical) and caps at MAX_MIXER_STREAMS. */
export function sortStreams(streams = [], maxItems = MAX_MIXER_STREAMS) {
	return [...streams]
		.sort((a, b) => {
			if (Boolean(a.muted) !== Boolean(b.muted)) {
				return a.muted ? 1 : -1;
			}

			return String(a.label ?? '').localeCompare(String(b.label ?? ''));
		})
		.slice(0, maxItems);
}
