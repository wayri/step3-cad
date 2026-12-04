const badges = {
 vertex: 'M20 21h6v6h-6z',
 edge: 'M19 27l8-8',
 face: 'M18 23l7-4 4 5-7 4z',
 component: 'M23 18l5 3v6l-5 3-5-3v-6z M18 21l5 3 5-3 M23 24v6',
};
const arrow = 'M3 2v17l4-4 4 7 3-2-4-7h6z';
const crosshair = 'M16 4v8 M16 20v8 M4 16h8 M20 16h8';
const orbit = 'M6 15a10 10 0 0 1 17-7l3 3 M26 5v6h-6 M26 17a10 10 0 0 1-17 7l-3-3 M6 27v-6h6';
const cache = new Map();

export function precisionCursor(kind = 'auto', measuring = false) {
 const key = kind + ':' + measuring;
 if (cache.has(key)) return cache.get(key);
 const isOrbit = kind === 'orbit';
 const centered = measuring || isOrbit;
 const primary = isOrbit ? orbit : measuring ? crosshair : arrow;
 const badge = !centered && badges[kind];
 const paths = `<path d="${primary}"${centered ? '' : ' fill="white"'} />` +
  (badge ? `<path d="${badge}"/>` : '');
 const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><g fill="none" stroke-linejoin="round"><g stroke="#fff" stroke-width="3.2">${paths}</g><g stroke="#17202b" stroke-width="1.25">${paths}</g></g></svg>`;
 const fallback = isOrbit ? 'grabbing' : measuring ? 'crosshair' : 'default';
 const cursor = `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${centered ? '16 16' : '3 2'}, ${fallback}`;
 cache.set(key, cursor);
 return cursor;
}
