// The API has no menu endpoint (orders carry free-form items), so menus live in the client.
// Demo kitchens get their own menu; any other restaurant gets one picked from its id.
const item = (section, name, price, veg, desc) => ({ section, name, price, veg, desc });

export const CUISINES = {
  biryani: {
    label: 'Hyderabadi, Biryani', color: '#B5482A', tone: '#F7E4DB',
    items: [
      item('Biryani', 'Chicken Dum Biryani', 289, false, 'Slow-cooked with saffron, served with mirchi ka salan and raita.'),
      item('Biryani', 'Mutton Dum Biryani', 389, false, 'Bone-in mutton, sealed and cooked on dum.'),
      item('Biryani', 'Paneer Tikka Biryani', 259, true, 'Charred paneer layered with long-grain rice.'),
      item('Starters', 'Chicken 65', 229, false, 'Crisp, curry-leaf and chilli tempered.'),
      item('Starters', 'Veg Seekh Kebab', 199, true, 'Minced vegetables and herbs, grilled on skewers.'),
      item('Sides', 'Mirchi ka Salan', 79, true, 'Peanut and sesame gravy with green chillies.'),
      item('Desserts', 'Double Ka Meetha', 119, true, 'Fried bread pudding in saffron milk.'),
    ],
  },
  southindian: {
    label: 'South Indian, Tiffin', color: '#2E6B47', tone: '#E1EFE5',
    items: [
      item('Breakfast', 'Masala Dosa', 119, true, 'Crisp rice crepe, potato palya, coconut chutney.'),
      item('Breakfast', 'Ghee Podi Idli (3)', 99, true, 'Soft idlis tossed in gingelly podi and ghee.'),
      item('Breakfast', 'Medu Vada (2)', 79, true, 'Lentil doughnuts with sambar.'),
      item('Mains', 'Bisi Bele Bath', 139, true, 'Rice, lentils and vegetables with spice blend.'),
      item('Mains', 'Curd Rice with Pickle', 99, true, 'Cooling, tempered with mustard and curry leaf.'),
      item('Drinks', 'Filter Coffee', 49, true, 'Decoction and hot milk, strong.'),
      item('Desserts', 'Rava Kesari', 69, true, 'Semolina, ghee, cardamom.'),
    ],
  },
  northindian: {
    label: 'North Indian, Tandoor', color: '#A9651B', tone: '#F8EAD2',
    items: [
      item('Mains', 'Butter Chicken', 329, false, 'Tandoori chicken in a tomato and butter gravy.'),
      item('Mains', 'Dal Makhani', 249, true, 'Black lentils simmered overnight.'),
      item('Mains', 'Paneer Lababdar', 279, true, 'Paneer in onion tomato masala.'),
      item('Breads', 'Butter Naan', 59, true, 'Tandoor-baked, brushed with butter.'),
      item('Breads', 'Laccha Paratha', 69, true, 'Layered whole-wheat bread.'),
      item('Starters', 'Chicken Tikka', 289, false, 'Yogurt and spice marinated, charred.'),
      item('Drinks', 'Sweet Lassi', 89, true, 'Thick curd, sugar, cardamom.'),
    ],
  },
  chinese: {
    label: 'Indo-Chinese', color: '#8E2A2A', tone: '#F6E0DF',
    items: [
      item('Noodles & Rice', 'Veg Hakka Noodles', 169, true, 'Wok-tossed with cabbage, carrot and spring onion.'),
      item('Noodles & Rice', 'Chicken Schezwan Fried Rice', 219, false, 'Hot, garlicky, with egg.'),
      item('Starters', 'Gobi Manchurian', 179, true, 'Crisp cauliflower in soy and garlic sauce.'),
      item('Starters', 'Chilli Chicken (Dry)', 239, false, 'Peppers, onion, green chilli.'),
      item('Starters', 'Veg Spring Rolls (6)', 149, true, 'Crunchy rolls with sweet chilli dip.'),
      item('Soups', 'Hot and Sour Soup', 129, true, 'Pepper forward, with tofu and mushroom.'),
      item('Drinks', 'Fresh Lime Soda', 69, true, 'Sweet, salted or mixed.'),
    ],
  },
  pizza: {
    label: 'Pizza, Pasta', color: '#B22A1E', tone: '#FAE3DF',
    items: [
      item('Pizza', 'Margherita (8 inch)', 249, true, 'Tomato, mozzarella, basil.'),
      item('Pizza', 'Pepperoni (8 inch)', 349, false, 'Spicy pepperoni, mozzarella.'),
      item('Pizza', 'Farmhouse (8 inch)', 319, true, 'Capsicum, mushroom, olives, onion.'),
      item('Pasta', 'Penne Arrabbiata', 229, true, 'Garlic, chilli and tomato.'),
      item('Pasta', 'Chicken Alfredo', 289, false, 'Creamy parmesan sauce.'),
      item('Sides', 'Garlic Bread (4)', 119, true, 'Butter, garlic, parsley.'),
      item('Desserts', 'Tiramisu Cup', 169, true, 'Coffee-soaked sponge, mascarpone.'),
    ],
  },
  healthy: {
    label: 'Bowls, Salads', color: '#3F7A3A', tone: '#E6F1DF',
    items: [
      item('Bowls', 'Grilled Chicken Rice Bowl', 279, false, 'Brown rice, greens, grilled chicken, tahini.'),
      item('Bowls', 'Falafel Hummus Bowl', 249, true, 'Quinoa, falafel, hummus, pickled onion.'),
      item('Bowls', 'Paneer Burrito Bowl', 259, true, 'Beans, corn, salsa, paneer.'),
      item('Salads', 'Greek Salad', 189, true, 'Cucumber, olives, feta, oregano.'),
      item('Salads', 'Sprouts and Pomegranate', 149, true, 'Lemon, mint, chaat masala.'),
      item('Drinks', 'Cold-pressed Orange', 119, true, 'No added sugar.'),
      item('Drinks', 'Cucumber Mint Cooler', 89, true, 'Light and sharp.'),
    ],
  },
};

export const DEMO_RESTAURANTS = [
  { name: 'Nawabi Biryani House', cuisine: 'biryani', email: 'nawabi@demo.tomato.live', lat: 12.9738, lng: 77.5981 },
  { name: 'Udupi Tiffin Room', cuisine: 'southindian', email: 'udupi@demo.tomato.live', lat: 12.9689, lng: 77.5912 },
  { name: 'Tandoor & Co.', cuisine: 'northindian', email: 'tandoor@demo.tomato.live', lat: 12.9765, lng: 77.6024 },
  { name: 'Wok Station', cuisine: 'chinese', email: 'wok@demo.tomato.live', lat: 12.9702, lng: 77.5871 },
  { name: 'Slice of Napoli', cuisine: 'pizza', email: 'napoli@demo.tomato.live', lat: 12.9791, lng: 77.5958 },
  { name: 'Green Bowl Kitchen', cuisine: 'healthy', email: 'greenbowl@demo.tomato.live', lat: 12.9667, lng: 77.6001 },
];

const hash = (s) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
export function cuisineFor(r) {
  const d = DEMO_RESTAURANTS.find((x) => x.name === r.name);
  if (d) return CUISINES[d.cuisine];
  const keys = Object.keys(CUISINES);
  return CUISINES[keys[hash(r.id) % keys.length]];
}
export function groupMenu(c) {
  const out = [];
  for (const it of c.items) {
    let g = out.find((x) => x.section === it.section);
    if (!g) out.push((g = { section: it.section, items: [] }));
    g.items.push(it);
  }
  return out;
}
