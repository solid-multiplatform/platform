import * as lngr_shaders from '@solid-multiplatform/renderer/webgl/shaders';
import { SHADERS_ENABLED } from '../core/config.js';
import type { CoreShaderManager } from '../core/intrinsicTypes.js';
import type {
  ShaderHolePunch,
  ShaderLinearGradient,
  ShaderRadialGradient,
  ShaderRounded,
  ShaderRoundedWithBorder,
  ShaderRoundedWithBorderAndShadow,
  ShaderRoundedWithShadow,
  ShaderShadow,
} from '../core/shaders.js';

export type {
  ShaderBorderPrefixedProps,
  ShaderBorderProps,
  ShaderEffectProps,
  ShaderHolePunch,
  ShaderHolePunchProps,
  ShaderLinearGradient,
  ShaderLinearGradientProps,
  ShaderRadialGradient,
  ShaderRadialGradientProps,
  ShaderRounded,
  ShaderRoundedProps,
  ShaderRoundedWithBorder,
  ShaderRoundedWithBorderAndShadow,
  ShaderRoundedWithBorderAndShadowProps,
  ShaderRoundedWithBorderProps,
  ShaderRoundedWithShadow,
  ShaderRoundedWithShadowProps,
  ShaderShadow,
  ShaderShadowPrefixedProps,
  ShaderShadowProps,
  Vec4,
  WebGlShader,
} from '../core/shaders.js';

export const defaultShaderRounded: ShaderRounded = lngr_shaders.Rounded;
export const defaultShaderShadow: ShaderShadow = lngr_shaders.Shadow;
export const defaultShaderRoundedWithShadow: ShaderRoundedWithShadow =
  lngr_shaders.RoundedWithShadow;
// TODO: lngr_shaders.RoundedWithBorderAndShadow doesn't support border-gap
export const defaultShaderRoundedWithBorderAndShadow =
  lngr_shaders.RoundedWithBorderAndShadow as ShaderRoundedWithBorderAndShadow;
export const defaultShaderHolePunch: ShaderHolePunch = lngr_shaders.HolePunch;
export const defaultShaderRadialGradient: ShaderRadialGradient =
  lngr_shaders.RadialGradient;
export const defaultShaderLinearGradient: ShaderLinearGradient =
  lngr_shaders.LinearGradient;
export const defaultShaderRoundedWithBorder =
  lngr_shaders.RoundedWithBorder as ShaderRoundedWithBorder;

export function registerDefaultShaderRounded(shManager: CoreShaderManager) {
  if (SHADERS_ENABLED)
    shManager.registerShaderType('rounded', defaultShaderRounded);
}
export function registerDefaultShaderShadow(shManager: CoreShaderManager) {
  if (SHADERS_ENABLED)
    shManager.registerShaderType('shadow', defaultShaderShadow);
}
export function registerDefaultShaderRoundedWithBorder(
  shManager: CoreShaderManager,
) {
  if (SHADERS_ENABLED)
    shManager.registerShaderType(
      'roundedWithBorder',
      defaultShaderRoundedWithBorder,
    );
}
export function registerDefaultShaderRoundedWithShadow(
  shManager: CoreShaderManager,
) {
  if (SHADERS_ENABLED)
    shManager.registerShaderType(
      'roundedWithShadow',
      defaultShaderRoundedWithShadow,
    );
}
export function registerDefaultShaderRoundedWithBorderAndShadow(
  shManager: CoreShaderManager,
) {
  if (SHADERS_ENABLED)
    shManager.registerShaderType(
      'roundedWithBorderWithShadow',
      defaultShaderRoundedWithBorderAndShadow,
    );
}
export function registerDefaultShaderHolePunch(shManager: CoreShaderManager) {
  if (SHADERS_ENABLED)
    shManager.registerShaderType('holePunch', defaultShaderHolePunch);
}
export function registerDefaultShaderRadialGradient(
  shManager: CoreShaderManager,
) {
  if (SHADERS_ENABLED)
    shManager.registerShaderType('radialGradient', defaultShaderRadialGradient);
}
export function registerDefaultShaderLinearGradient(
  shManager: CoreShaderManager,
) {
  if (SHADERS_ENABLED)
    shManager.registerShaderType('linearGradient', defaultShaderLinearGradient);
}

export function registerDefaultShaders(shManager: CoreShaderManager) {
  if (SHADERS_ENABLED) {
    registerDefaultShaderRounded(shManager);
    registerDefaultShaderShadow(shManager);
    registerDefaultShaderRoundedWithBorder(shManager);
    registerDefaultShaderRoundedWithShadow(shManager);
    registerDefaultShaderRoundedWithBorderAndShadow(shManager);
    registerDefaultShaderHolePunch(shManager);
    registerDefaultShaderRadialGradient(shManager);
    registerDefaultShaderLinearGradient(shManager);
  }
}
