import {
  CoreShaderNode,
  resolveShaderProps,
  type CoreShaderType,
} from './renderers/CoreShaderNode.js';
import type { CoreShaderProgram } from './renderers/CoreShaderProgram.js';
import type { Stage } from './Stage.js';

export type ShaderMap = Record<string, CoreShaderType>;

export type ExtractProps<Props> = {
  [K in keyof Props]: Props[K] extends { default: infer D } ? D : Props[K];
};

export type PartialShaderProps<Props> = Partial<ExtractProps<Props>>;
export type ExtractShaderProps<T extends keyof ShaderMap> = ExtractProps<
  ShaderMap[T]['props']
>;
export type OptionalShaderProps<T extends keyof ShaderMap> = PartialShaderProps<
  ShaderMap[T]['props']
>;

export class CoreShaderManager {
  protected shTypes: ShaderMap = {};
  protected shCache: Map<string, CoreShaderProgram> = new Map();

  /**
   * valuesCache is used to store calculations that can be shared between shader nodes.
   */
  protected valuesCache: Map<string, Record<string, unknown>> = new Map();
  protected valuesCacheUsage: Map<string, number> = new Map();

  constructor(readonly stage: Stage) {}

  registerShaderType(name: string, shType: CoreShaderType): void {
    /**
     * block name duplicates
     */
    if (this.shTypes[name] !== undefined) {
      console.warn(
        `ShaderType already exists with the name: ${name}. Breaking off registration.`,
      );
      return;
    }
    /**
     * Check renderer if shader type is supported.
     */
    if (this.stage.renderer.supportsShaderType(shType) === false) {
      console.warn(
        `The renderer being used does not support this shader type. Breaking off registration.`,
      );
      return;
    }
    this.shTypes[name] = shType;
  }

  /**
   * Loads a shader (if not already loaded) and returns a controller for it.
   *
   * @param shType
   * @param props
   * @returns
   */
  /** Whether a type is registered under `name`. */
  hasShaderType(name: string): boolean {
    return this.shTypes[name] !== undefined;
  }

  createShader<Name extends keyof ShaderMap>(
    name: Name,
    props?: Record<string, unknown>,
  ): CoreShaderNode | null {
    const shType = this.shTypes[name as string] as ShaderMap[Name];
    if (shType === undefined) {
      // The scene contract's answer for a kind this backend has not, said
      // outright: it used to be the stage's default shader node, which is
      // null on Canvas 2D and a shader on this package's WebGL engine. A
      // node given null draws with the default (CoreNode's shader setter).
      console.warn(`Shader type ${String(name)} is not registered`);
      return null;
    }
    let shaderKey = name as string;
    if (shType.props !== undefined) {
      /**
       * if props is undefined create empty obj to fill
       */
      props = props || {};
      /**
       * resolve shader values
       */
      resolveShaderProps(props, shType.props);
      if (shType.getCacheMarkers !== undefined) {
        shaderKey += `-${shType.getCacheMarkers(props)}`;
      }
    }

    if (this.stage.renderer.mode === 'canvas') {
      return this.stage.renderer.createShaderNode(shaderKey, shType, props);
    }

    /**
     * get shaderProgram by cacheKey
     */
    let shProgram = this.shCache.get(shaderKey);

    /**
     * if shaderProgram was not found create a new one
     */
    if (shProgram === undefined) {
      try {
        shProgram = this.stage.renderer.createShaderProgram(shType, props)!;
        this.shCache.set(shaderKey, shProgram);
      } catch (e) {
        // The renderer trips `isContextLost` when shader creation fails due to
        // a lost GL context. That is unrecoverable in-place (the consumer
        // reloads on the `contextLost` event), so fall back to the default
        // shader node instead of letting the throw propagate through the app's
        // reactive layer. A genuine GLSL compile error (context not lost) is a
        // real bug and is rethrown so it surfaces loudly.
        if (this.stage.isContextLost === true) {
          return this.stage.defShaderNode;
        }
        throw e;
      }
    }

    return this.stage.renderer.createShaderNode(
      shaderKey,
      shType,
      props,
      shProgram,
    );
  }

  mutateShaderValueUsage(key: string, mutation: number) {
    let usage = this.valuesCacheUsage.get(key) || 0;
    this.valuesCacheUsage.set(key, usage + mutation);
  }

  getShaderValues(key: string) {
    const values = this.valuesCache.get(key);
    if (values === undefined) {
      return undefined;
    }
    this.mutateShaderValueUsage(key, 1);
    return values;
  }

  setShaderValues(key: string, values: Record<string, unknown>) {
    this.valuesCache.set(key, values);
    this.mutateShaderValueUsage(key, 1);
  }

  /**
   * Drop cached shader values no node holds any more. One pass, no copy:
   * deleting the current entry while iterating a Map is well defined.
   */
  cleanup() {
    const usage = this.valuesCacheUsage;
    for (const [key, count] of usage) {
      if (count <= 0) {
        usage.delete(key);
        this.valuesCache.delete(key);
      }
    }
  }
}
