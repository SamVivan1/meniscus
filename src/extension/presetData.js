// Pure serialization and schema-validated import helpers for Meniscus setup presets.
// Free of any gi:// imports so Node can unit-test it directly.

export const PRESET_FORMAT = 'meniscus-preset';
export const PRESET_SCHEMA_VERSION = 1;
export const MAX_PRESET_BYTES = 262144;

/** Serializes a settings map into deterministic formatted JSON. */
export function serializePreset(settingsMap = {}, appVersion = '0.17.0') {
	const sorted = {};

	for (const key of Object.keys(settingsMap).sort()) {
		sorted[key] = settingsMap[key];
	}

	return `${JSON.stringify({
		format: PRESET_FORMAT,
		version: PRESET_SCHEMA_VERSION,
		appVersion,
		settings: sorted,
	}, null, 2)}\n`;
}

/** Validates a preset JSON string against a schema descriptor map. */
export function parsePreset(rawText, schemaSpec = {}) {
	if (typeof rawText !== 'string' || rawText.length === 0) {
		return { ok: false, error: 'Preset file is empty.', applied: {}, skipped: [] };
	}

	if (rawText.length > MAX_PRESET_BYTES) {
		return { ok: false, error: 'Preset file exceeds 256 KiB limit.', applied: {}, skipped: [] };
	}

	let parsed;

	try {
		parsed = JSON.parse(rawText);
	} catch (error) {
		return { ok: false, error: `Invalid JSON: ${error.message}`, applied: {}, skipped: [] };
	}

	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		return { ok: false, error: 'Preset root must be a JSON object.', applied: {}, skipped: [] };
	}

	if (parsed.format !== PRESET_FORMAT) {
		return { ok: false, error: `Unsupported preset format (expected "${PRESET_FORMAT}").`, applied: {}, skipped: [] };
	}

	if (!parsed.settings || typeof parsed.settings !== 'object' || Array.isArray(parsed.settings)) {
		return { ok: false, error: 'Preset "settings" field must be an object.', applied: {}, skipped: [] };
	}

	const applied = {};
	const skipped = [];

	for (const [key, value] of Object.entries(parsed.settings)) {
		const spec = schemaSpec[key];

		if (!spec) {
			skipped.push(key);
			continue;
		}

		if (spec.type === 'b') {
			if (typeof value === 'boolean') {
				applied[key] = value;
			} else {
				skipped.push(key);
			}
		} else if (spec.type === 'i') {
			if (typeof value === 'number' && Number.isInteger(value)) {
				const minOk = spec.min === undefined || value >= spec.min;
				const maxOk = spec.max === undefined || value <= spec.max;

				if (minOk && maxOk) {
					applied[key] = value;
				} else {
					skipped.push(key);
				}
			} else {
				skipped.push(key);
			}
		} else if (spec.type === 's') {
			if (typeof value === 'string') {
				if (!Array.isArray(spec.choices) || spec.choices.includes(value)) {
					applied[key] = value;
				} else {
					skipped.push(key);
				}
			} else {
				skipped.push(key);
			}
		} else if (spec.type === 'as') {
			if (Array.isArray(value) && value.every(entry => typeof entry === 'string')) {
				applied[key] = value;
			} else {
				skipped.push(key);
			}
		} else {
			skipped.push(key);
		}
	}

	return { ok: true, applied, skipped };
}
