// Pure helpers for Dock Folder Stacks (Grid/Fan layouts and lazy thumbnail eligibility).
// Free of any gi:// imports so Node can unit-test it directly.

export const MAX_STACK_ITEMS = 12;
export const MAX_DOCK_FOLDERS = 6;
export const THUMB_SIZE = 64;
export const MAX_THUMB_BYTES = 8 * 1024 * 1024;

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|avif)$/i;

/** Returns true when a file is safe and small enough for a lazy 64px thumbnail decode. */
export function isThumbnailCandidate({ name = '', mimeType = '', size = null } = {}) {
	if (Number.isFinite(size) && size > MAX_THUMB_BYTES) {
		return false;
	}

	const mime = String(mimeType ?? '').toLowerCase();

	if (mime.startsWith('image/') && !mime.includes('svg')) {
		return true;
	}

	return IMAGE_EXT_RE.test(String(name ?? ''));
}

/** Normalizes, deduplicates, and caps custom dock stack folder paths. */
export function normalizeFolderList(paths = [], max = MAX_DOCK_FOLDERS) {
	if (!Array.isArray(paths)) {
		return [];
	}

	const seen = new Set();
	const result = [];

	for (const raw of paths) {
		if (typeof raw !== 'string') {
			continue;
		}

		const trimmed = raw.trim();

		if (!trimmed) {
			continue;
		}

		const normalized = trimmed.length > 1 ? trimmed.replace(/\/+$/, '') : trimmed;

		if (seen.has(normalized)) {
			continue;
		}

		seen.add(normalized);
		result.push(normalized);

		if (result.length >= max) {
			break;
		}
	}

	return result;
}

/** Maps a folder path to a fitting symbolic/themed folder icon name. */
export function folderIconName(path = '') {
	const clean = String(path ?? '').replace(/\/+$/, '');
	const base = clean.slice(clean.lastIndexOf('/') + 1).toLowerCase();

	switch (base) {
	case 'downloads':
	case 'download':
		return 'folder-download';
	case 'pictures':
	case 'screenshots':
	case 'images':
	case 'photos':
		return 'folder-pictures';
	case 'documents':
	case 'docs':
		return 'folder-documents';
	case 'music':
	case 'audio':
		return 'folder-music';
	case 'videos':
	case 'movies':
		return 'folder-videos';
	case 'public':
		return 'folder-publicshare';
	default:
		return 'folder';
	}
}

/** Computes subtle quadratic arc offsets for Fan view rows. */
export function computeFanOffsets(count = 0) {
	const safe = Math.max(0, Math.floor(count));

	if (safe <= 1) {
		return safe === 1 ? [{ shiftX: 0, opacityStep: 1 }] : [];
	}

	const out = [];

	for (let i = 0; i < safe; i++) {
		const t = i / (safe - 1);
		const shiftX = Math.round(14 * (1 - t) * (1 - t));

		out.push({ shiftX, opacityStep: 0.85 + 0.15 * t });
	}

	return out;
}
