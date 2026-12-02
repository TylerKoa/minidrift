// Scrap-screw unlocks for the garage, effects and customization.

export const UNLOCK_COSTS = {
  'car:gt': 18,
  'car:trail': 14,
  'car:truck': 22,
  'mod:kit:1': 8,
  'mod:wing:1': 6,
  'mod:wing:2': 12,
  'mod:pipes:1': 8,
  'mod:camber:1': 6,
  'mod:camber:2': 12,
  'paint:sunset': 3,
  'paint:magma': 4,
  'paint:sakura': 4,
  'paint:mint': 3,
  'paint:sky': 3,
  'paint:midnight': 5,
  'paint:pearl': 5,
  'glow:rainbow': 10,
  'glow:#ff5fd2': 5,
  'glow:#3ee6ff': 5,
  'glow:#9b6bff': 6,
  'glow:#8cff5a': 5,
  'glow:#ffa63d': 5,
  'smoke:rainbow': 8,
  'smoke:flame': 10,
  'smoke:sakura': 12,
  'smoke:sparkle': 10,
  'smoke:hearts': 12,
  'vibe:morning': 4,
  'vibe:sunny': 4,
  'vibe:dusk': 6,
  'vibe:night': 8,
  'weather:rain': 5,
  'weather:storm': 8,
  'weather:snow': 7,
  'weather:fog': 5,
};

export const unlockId = (kind, key) => `${kind}:${key}`;
export const unlockCost = (id) => UNLOCK_COSTS[id] || 0;
export const isUnlocked = (settings, id) => unlockCost(id) === 0 || !!(settings && settings.unlocked && settings.unlocked[id]);

export function draftUnlockIds(draft) {
  const ids = [];
  if (!draft) return ids;
  if (draft.paint) ids.push(unlockId('paint', draft.paint));
  if (draft.glow) ids.push(unlockId('glow', draft.glow));
  if (draft.smoke) ids.push(unlockId('smoke', draft.smoke));
  const look = draft.look || {};
  if (look.body) ids.push(unlockId('car', look.body));
  if (look.kit) ids.push(unlockId('mod', `kit:${look.kit}`));
  if (look.wing) ids.push(unlockId('mod', `wing:${look.wing}`));
  if (look.pipes) ids.push(unlockId('mod', `pipes:${look.pipes}`));
  if (look.camber) ids.push(unlockId('mod', `camber:${look.camber}`));
  return ids;
}

export function draftUnlockCost(settings, draft) {
  return draftUnlockIds(draft).reduce((sum, id) => sum + (isUnlocked(settings, id) ? 0 : unlockCost(id)), 0);
}

export function selectedUnlockIds(settings) {
  const ids = [];
  if (!settings) return ids;
  if (settings.paint) ids.push(unlockId('paint', settings.paint));
  if (settings.glow) ids.push(unlockId('glow', settings.glow));
  if (settings.smoke) ids.push(unlockId('smoke', settings.smoke));
  if (settings.vibe) ids.push(unlockId('vibe', settings.vibe));
  if (settings.weather) ids.push(unlockId('weather', settings.weather));
  const look = settings.look || {};
  if (look.body) ids.push(unlockId('car', look.body));
  if (look.kit) ids.push(unlockId('mod', `kit:${look.kit}`));
  if (look.wing) ids.push(unlockId('mod', `wing:${look.wing}`));
  if (look.pipes) ids.push(unlockId('mod', `pipes:${look.pipes}`));
  if (look.camber) ids.push(unlockId('mod', `camber:${look.camber}`));
  return ids;
}
