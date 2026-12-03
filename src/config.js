// Tunables for the world, biomes, sky and car paint.

export const ROAD = {
  halfWidth: 3.6, // asphalt half width (car is ~2 m long)
  shoulder: 1.0, // gravel strip outside the asphalt
  step: 2, // meters between road samples
  lift: 0.07, // asphalt height above terrain
  chunkPoints: 40, // road samples per road mesh chunk
};

export const TERRAIN = {
  chunkSize: 60,
  cell: 3,
  viewRadius: 6, // in chunks
  flatStart: 9.5, // distance from road center where hills may begin
  flatEnd: 40,
  waterLevel: -12.5,
};

export const BIOME_LENGTH = 1100;
export const GOOGLE_CLIENT_ID = ''; // paste a Google OAuth web client id to enable Google sign-in // meters (along the road's general direction) per biome

// Each biome: ground colors, leaf colors, prop weights. Material names come from the Blender props.
export const BIOMES = [
  {
    key: 'meadow',
    name: 'Clover Meadow',
    season: 'summer',
    grass: ['#8DCB5F', '#7FC157', '#9ACF68', '#86C65B'],
    rock: '#A7A6B3',
    dirt: '#C7A574',
    leaves: ['#5DB55A', '#6BC062', '#52A956'],
    pine: ['#3E8E5A', '#448F5E'],
    petal: ['#FFFFFF', '#FFE07A', '#F7A8C4'],
    density: 0.85,
    flowers: 0.8,
    house: 0.16,
    windmill: 0.05,
    fence: 0.4,
    props: { Tree_Round: 3, Tree_Pine: 1.4, Tree_Tall: 1.4, Bush: 2.2, Rock_A: 0.6, Rock_B: 0.6 },
  },
  {
    // a giant kid's bedroom: the road drives in through the front door of a huge house and turns
    // into an orange toy track (see toyroom.js). Shorter than the others; it has walls at both ends.
    key: 'toyroom',
    name: 'Toy Room',
    season: 'indoors',
    length: 820,
    grass: ['#D9A46A', '#CE985E', '#E2B07A', '#C78F57'], // floorboards
    rock: '#B07A48',
    dirt: '#E8D2B0',
    leaves: ['#E0413F', '#F2B33D', '#3F6FD6', '#59C135'],
    pine: ['#59C135'],
    petal: ['#FFFFFF'],
    density: 0,
    flowers: 0,
    house: 0,
    windmill: 0,
    fence: 0,
    props: {},
  },
  {
    key: 'sakura',
    name: 'Sakura Hills',
    season: 'spring',
    grass: ['#A9D77D', '#9DCF73', '#B4DC88', '#A3D27A'],
    rock: '#B1ACB8',
    dirt: '#CFAE82',
    leaves: ['#F6B3C8', '#F3A2BC', '#F9C7D7', '#FFFFFF'],
    pine: ['#4F9668', '#5A9E70'],
    petal: ['#FFD1E0', '#FFFFFF', '#F7A8C4'],
    density: 0.8,
    flowers: 1.0,
    house: 0.12,
    windmill: 0.0,
    fence: 0.15,
    props: { Tree_Round: 4.5, Tree_Tall: 0.6, Tree_Pine: 0.4, Bush: 1.6, Rock_A: 0.6, Rock_B: 0.7 },
  },
  {
    key: 'autumn',
    name: 'Maple Ridge',
    season: 'autumn',
    grass: ['#C8B45E', '#BCA855', '#D2BE6A', '#C2AE59'],
    rock: '#A9A09A',
    dirt: '#B98E5E',
    leaves: ['#E8833A', '#D9534F', '#F2B33D', '#C9472F', '#EE9B45'],
    pine: ['#4A7F55', '#3F7550'],
    petal: ['#FFE07A', '#F2B33D', '#FFFFFF'],
    density: 1.0,
    flowers: 0.3,
    house: 0.1,
    windmill: 0.03,
    fence: 0.35,
    props: { Tree_Round: 3.2, Tree_Tall: 2, Tree_Pine: 1.4, Bush: 1.6, Rock_A: 0.8, Rock_B: 0.7 },
  },
  {
    key: 'snow',
    name: 'Frosty Pass',
    season: 'winter',
    grass: ['#EEF3F8', '#E4EBF3', '#F6F9FC', '#E9EFF6'],
    rock: '#9AA3B5',
    dirt: '#C9CFD8',
    leaves: ['#E8F0F2', '#D9E6E6'],
    pine: ['#3D7563', '#4A7F6C', '#E3EEF0'],
    petal: ['#FFFFFF', '#CFE3FF'],
    density: 0.9,
    flowers: 0.05,
    house: 0.1,
    windmill: 0.0,
    fence: 0.2,
    props: { Tree_Pine: 5, Tree_Tall: 0.6, Tree_Round: 0.4, Bush: 0.6, Rock_A: 1.6, Rock_B: 1.2 },
  },
  {
    key: 'lavender',
    name: 'Lavender Coast',
    season: 'summer',
    grass: ['#9DC56B', '#A6CB74', '#93BE63', '#A0C76F'],
    rock: '#B4AFC2',
    dirt: '#D2B98C',
    leaves: ['#6DB560', '#7FC06A', '#5FAE5D'],
    pine: ['#3E8E5A'],
    petal: ['#B497E8', '#9F7FE0', '#C8B0F0', '#FFFFFF'],
    density: 0.55,
    flowers: 2.6,
    house: 0.14,
    windmill: 0.08,
    fence: 0.45,
    props: { Tree_Round: 1.8, Tree_Tall: 2.2, Tree_Pine: 0.5, Bush: 2, Rock_A: 0.5, Rock_B: 0.6 },
  },
  {
    key: 'beach',
    name: 'Sunny Beach',
    season: 'summer',
    grass: ['#E9D9A8', '#E2CD94', '#F0E2B8', '#DCC488'],
    rock: '#B8B2A6',
    dirt: '#E6D6A4',
    leaves: ['#5DB55A', '#7FC96A', '#4FA85A'],
    pine: ['#3E8E5A', '#4FA85A'],
    petal: ['#FFFFFF', '#FFE07A', '#F7A8C4'],
    density: 0.5,
    flowers: 0.5,
    house: 0.08,
    windmill: 0.0,
    fence: 0.1,
    props: { Tree_Tall: 3.2, Tree_Round: 1.2, Tree_Pine: 0.4, Bush: 1.4, Rock_A: 0.8, Rock_B: 0.8 },
  },
  {
    key: 'desert',
    name: 'Sunbaked Desert',
    season: 'summer',
    grass: ['#E3B76B', '#D9A95C', '#EBC07E', '#D2A052'],
    rock: '#B5794A',
    dirt: '#C98F52',
    leaves: ['#7FA85A', '#93B96B'],
    pine: ['#6F9A52'],
    petal: ['#F7A8C4', '#FFE07A'],
    density: 0.35,
    flowers: 0.15,
    house: 0.03,
    windmill: 0.02,
    fence: 0.05,
    props: { Tree_Tall: 0.7, Tree_Round: 0.4, Tree_Pine: 0.2, Bush: 2.2, Rock_A: 2.2, Rock_B: 1.8 },
  },
  {
    key: 'mushroom',
    name: 'Mushroom Hollow',
    season: 'autumn',
    grass: ['#7FA85A', '#6F9A4E', '#8DB468', '#759E54'],
    rock: '#8A7F72',
    dirt: '#8A6A4A',
    leaves: ['#E0413F', '#F28C4B', '#7FB069', '#B497E8'],
    pine: ['#3F7550', '#4A7F55'],
    petal: ['#FFFFFF', '#F7A8C4', '#FFE07A'],
    density: 1.0,
    flowers: 1.2,
    house: 0.05,
    windmill: 0.0,
    fence: 0.1,
    props: { Tree_Round: 3.4, Tree_Tall: 1.6, Tree_Pine: 1.2, Bush: 2.6, Rock_A: 0.7, Rock_B: 0.7 },
  },
  {
    key: 'neon',
    name: 'Neon Nights',
    season: 'special',
    grass: ['#2E3A67', '#354478', '#28335C', '#3A4A85'],
    rock: '#6B5CA5',
    dirt: '#4A3A6B',
    leaves: ['#3EE6FF', '#FF5FD2', '#8CFF5A', '#9B6BFF'],
    pine: ['#2EC4B6', '#3EE6FF'],
    petal: ['#FF5FD2', '#3EE6FF', '#FFFFFF'],
    density: 0.7,
    flowers: 1.4,
    house: 0.06,
    windmill: 0.0,
    fence: 0.0,
    props: { Tree_Round: 2.4, Tree_Tall: 2.0, Tree_Pine: 1.4, Bush: 1.8, Rock_A: 0.8, Rock_B: 0.8 },
  },
];

// Sky keyframes across a 0..1 "time of day" loop.
const NIGHT = {
  zenith: '#0B1436', horizon: '#2E3D6B', sun: '#A9BEFF', sunI: 0.8, hemiSky: '#5A6DAD', hemiGround: '#252C45',
  hemiI: 1.0, envI: 0.45, elev: 38, az: 0.9, night: 1, fogNear: 40, fogFar: 330,
};
export const SKY_KEYS = [
  { t: 0.0, ...NIGHT },
  { t: 0.12, ...NIGHT },
  {
    t: 0.25, zenith: '#7FB9EA', horizon: '#FCE2C6', sun: '#FFE4BD', sunI: 2.1, hemiSky: '#CFE6FF', hemiGround: '#A8916F',
    hemiI: 0.9, envI: 0.75, elev: 16, az: -0.7, night: 0, fogNear: 70, fogFar: 430,
  },
  {
    t: 0.42, zenith: '#4C99E6', horizon: '#CDE6F6', sun: '#FFF6E6', sunI: 2.7, hemiSky: '#D8EDFF', hemiGround: '#90A26C',
    hemiI: 0.95, envI: 0.85, elev: 52, az: 0.2, night: 0, fogNear: 90, fogFar: 470,
  },
  {
    t: 0.62, zenith: '#6E9FD5', horizon: '#FFC79C', sun: '#FFB46E', sunI: 2.5, hemiSky: '#FFDCBC', hemiGround: '#8A7A5A',
    hemiI: 0.85, envI: 0.75, elev: 11, az: 0.35, night: 0, fogNear: 70, fogFar: 440,
  },
  {
    t: 0.78, zenith: '#3A3A7A', horizon: '#F2949C', sun: '#FF8F70', sunI: 1.35, hemiSky: '#BD8FCF', hemiGround: '#4A3A5A',
    hemiI: 0.8, envI: 0.55, elev: 3.5, az: 0.4, night: 0.35, fogNear: 55, fogFar: 380,
  },
  { t: 0.9, ...NIGHT },
  { t: 1.0, ...NIGHT },
];

export const VIBES = [
  { key: 'morning', name: 'morning', t: 0.25 },
  { key: 'sunny', name: 'sunny', t: 0.42 },
  { key: 'golden', name: 'golden', t: 0.62 },
  { key: 'dusk', name: 'dusk', t: 0.78 },
  { key: 'night', name: 'night', t: 0.05 },
];

export const PAINTS = [
  { key: 'chicane', name: 'Chicane Yellow', color: '#F2B33D' },
  { key: 'sunset', name: 'Sunset Orange', color: '#FF7A45' },
  { key: 'magma', name: 'Magma Red', color: '#E0413F' },
  { key: 'sakura', name: 'Sakura Pink', color: '#F59BB8' },
  { key: 'mint', name: 'Mint', color: '#7FD6B3' },
  { key: 'sky', name: 'Sky Blue', color: '#6FB5F0' },
  { key: 'midnight', name: 'Midnight', color: '#3B4A8C' },
  { key: 'pearl', name: 'Pearl White', color: '#F4F1EA' },
];

export const DRIFT_TIERS = [
  { min: 0, word: 'drift' },
  { min: 1200, word: 'nice' },
  { min: 3500, word: 'smooth' },
  { min: 8000, word: 'dreamy' },
  { min: 16000, word: 'legendary' },
  { min: 32000, word: 'cosmic' },
];
