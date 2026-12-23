// The rules of the tray, free of any Shell import so that Node can test them.

/** Splits what an app registers with: a bus name, an object path of the sender, or both in one. */
export function parseService(service, sender) {
	const slash = service.indexOf('/');

	if (slash === -1) {
		return { bus: service, path: '/StatusNotifierItem' };
	}

	return { bus: service.slice(0, slash) || sender, path: service.slice(slash) };
}

/** What to remember an item by. All Electron apps give the same names, so those need the name of their program. */
export function identify(id, program) {
	return id && !/^chrome_status_icon_\d+$/.test(id) ? id : [program, id].filter(Boolean).join(':');
}

/** `_File` -> `File`, `a__b` -> `a_b`: menus mark the letter of a shortcut like this. */
export function plainLabel(label) {
	return label.replace(/_(.)/gs, '$1').replace(/_$/, '').slice(0, 200);
}

/**
 * The smallest picture that is large enough, or else the largest one.
 *
 * @param {{width: number, height: number, bytes: number}[]} pictures `bytes` is how much data there is
 * @param {number} size
 */
export function bestPicture(pictures, size) {
	const sound = pictures
		.filter(({ width, height, bytes }) => width > 0 && height > 0 && width <= 1024 && height <= 1024 && bytes === width * height * 4)
		.sort((a, b) => a.width - b.width);

	return sound.find(({ width }) => width >= size) ?? sound.at(-1) ?? null;
}

/** Puts `keys` in the order of `order`, and those that are not in there last. */
export function inOrder(keys, order) {
	const rank = key => order.includes(key) ? order.indexOf(key) : order.length;

	return [...keys].sort((a, b) => rank(a) - rank(b));
}

/** Saves a new order of the `shown` ones. Apps that are not running keep their place among them. */
export function mergeOrder(saved, shown) {
	const left = [...new Set(shown)];
	const present = new Set(left);
	const merged = saved.map(key => present.has(key) ? left.shift() : key);

	return [...new Set([...merged, ...left])];
}

/**
 * Where everything lies on the board: a title, the pinned ones, another title, and the rest.
 *
 * @param {number} pinned how many
 * @param {number} others how many
 * @param {{columns: number, width: number, height: number, title: number}} sizes of a cell and of a title
 */
export function board(pinned, others, { columns, width, height, title }) {
	// An empty part keeps one row to drop something on.
	const rows = count => Math.max(1, Math.ceil(count / columns));
	const place = (top, count) => Array.from({ length: count }, (_, index) =>
		({ x: index % columns * width, y: top + Math.floor(index / columns) * height }));
	const second = title + rows(pinned) * height;

	return {
		pinned: place(title, pinned),
		others: place(second + title, others),
		second,
		height: second + title + rows(others) * height,
	};
}

/** Which slot the middle of a dragged cell is over. The counts are without the dragged one. */
export function slotAt(x, y, pinned, others, sizes) {
	const { columns, width, height, title } = sizes;
	// The part that is under the pointer has room for the dragged one.
	const { second } = board(pinned, others, sizes);
	const isPinned = y < second + title / 2;
	const row = Math.max(0, Math.floor((y - title - (isPinned ? 0 : second)) / height));
	const column = Math.min(columns - 1, Math.max(0, Math.floor(x / width)));

	return { isPinned, index: Math.min(isPinned ? pinned : others, row * columns + column) };
}
