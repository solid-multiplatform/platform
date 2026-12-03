import { easingFunction } from '../common/easing.js';
import type { Easing } from './animation-types.js';

/**
 * Names only this backend takes, kept for the apps that use them. Every
 * other name and `cubic-bezier()` is the scene contract's (common/easing.ts).
 */
const easings: { [name: string]: Easing } = {
  easeIn: t => t * t,
  easeOut: t => 1 - (1 - t) * (1 - t),
  easeInOut: t => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
  quadIn: t => t * t,
  quadOut: t => t * (2 - t),
  quadInOut: t => (t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t),
  cubicIn: t => t * t * t,
  cubicOut: t => 1 - Math.pow(1 - t, 3),
  cubicInOut: t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2)
};

export function resolveEasing(easing?: string | Easing): Easing {
  if (typeof easing === 'string' && easings[easing] !== undefined) return easings[easing];
  return easingFunction(easing);
}
