// Templating, icons and category data shared by every screen.
class Safe { constructor(s) { this.s = s; } toString() { return this.s; } }

const escape = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const show = (v) => (v instanceof Safe ? v.s : Array.isArray(v) ? v.map(show).join('') : v === null || v === undefined || v === false ? '' : escape(v));

/** Everything interpolated is escaped unless it came from html`` itself. */
export const html = (strings, ...values) => new Safe(strings.reduce((out, s, i) => out + show(values[i - 1]) + s));

const PATHS = {
  home: 'M3 11l9-7 9 7M6 9v11h12V9', list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01', clock: 'M12 3a9 9 0 100 18 9 9 0 000-18M12 7v5l3 2',
  chart: 'M5 20V11M12 20V4M19 20v-6', gear: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4', plus: 'M12 5v14M5 12h14',
  people: 'M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7M2.5 20c0-4 3-6 6.500-6s6.500 2 6.500 6M16 4.500a3.500 3.500 0 010 6M18 14.500c2.200.7 3.500 2.500 3.500 5.500',
  person: 'M12 11a4 4 0 100-8 4 4 0 000 8M4 21c0-5 3.500-7 8-7s8 2 8 7', close: 'M6 6l12 12M18 6L6 18', repeat: 'M4 11V9a3 3 0 013-3h12l-3-3M20 13v2a3 3 0 01-3 3H5l3 3',
  trip: 'M4 8h16v12H4zM9 8V4h6v4M8 8v12M16 8v12', couple: 'M12 20S4 15 4 9a4 4 0 018-1 4 4 0 018 1c0 6-8 11-8 11z', other: 'M5 5h14v14H5zM9 10h6M9 14h4',
  food: 'M7 3v18M4 3v5a3 3 0 006 0V3M17 21v-7h-3c0-6 1-10 3-11v11', groceries: 'M3 4h3l2 11h10l2-8H7M9 20h.01M17 20h.01', stay: 'M3 19V6M3 15h18v4M21 15v-2a3 3 0 00-3-3h-8v5M6.500 11.500h.01',
  flight: 'M21 4L3 11l6 3 3 6 9-16zM9 14l4-4', transport: 'M5 17V6h14v11zM5 12h14M8 17v3M16 17v3M8.500 14.500h.01M15.500 14.500h.01', fun: 'M3 8h18v3a2 2 0 000 4v3H3v-3a2 2 0 000-4zM14 8v10',
  shopping: 'M5 8h14l1 12H4zM9 8a3 3 0 016 0', rent: 'M8 14a4 4 0 113-3l9 9M16 16l2-2', utilities: 'M13 2L5 14h6l-1 8 9-13h-6z', health: 'M9 4h6v5h5v6h-5v5H9v-5H4V9h5z',
  payment: 'M3 8h15l-3-3M21 16H6l3 3',
};
export const icon = (name) => html`<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="${PATHS[name] ?? PATHS.other}"/></svg>`;

export const CATEGORIES = {
  food: 'Food and drink', groceries: 'Groceries', stay: 'Accommodation', flight: 'Flights', transport: 'Transport', fun: 'Activities',
  shopping: 'Shopping', rent: 'Rent', utilities: 'Bills and utilities', health: 'Health', other: 'Other',
};

const HINTS = {
  flight: 'flight airline airfare plane', stay: 'hotel hostel airbnb apartment villa resort lodge', groceries: 'grocery groceries supermarket',
  transport: 'taxi cab uber train bus metro tram ferry fuel petrol gas parking toll car', rent: 'rent mortgage',
  food: 'dinner lunch breakfast brunch coffee cafe restaurant pizza drinks bar beer wine snack snacks food',
  fun: 'ticket tickets museum tour concert movie cinema show surf ski game', utilities: 'electricity water internet wifi phone bill sim',
  health: 'pharmacy doctor medicine dentist gym insurance', shopping: 'souvenir souvenirs gift gifts clothes shoes',
};
export function guessCategory(text) {
  const words = new Set(text.toLowerCase().split(/[^a-z]+/));
  return Object.keys(HINTS).find((c) => HINTS[c].split(' ').some((w) => words.has(w))) ?? 'other';
}
