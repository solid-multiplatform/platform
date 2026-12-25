import { Button, Switch, Slider, Progress, Label } from '@nativescript/core';
import { getRenderer } from '@solid-multiplatform/platform';
import { nativeEditorHost } from './editors.mjs';
import { sceneToHost } from './scene-units.mjs';
const views = {
  button: Button,
  switch: Switch,
  slider: Slider,
  progress: Progress,
  label: Label,
};
/**
 * Native controls and text fields laid over the scene, inside `root`. Their
 * bounds are in scene units, as every other target's are, and are placed at
 * the scene's scale (scene-units.mjs).
 */
export function nativeControls(root, target) {
  return {
    ...nativeEditorHost(root, target, getRenderer),
    create(kind) {
      const view = new views[kind]();
      view.horizontalAlignment = 'left';
      view.verticalAlignment = 'top';
      root.addChild(view);
      let current,
        updating = false;
      const tap = () => current?.onActivate?.();
      const changed = (e) => {
        if (!updating) current?.onValue?.(Number(e.value));
      };
      view.on('tap', tap);
      const valueEvent = kind === 'switch' ? 'checkedChange' : 'valueChange';
      view.on(valueEvent, changed);
      return {
        focus: () => view.focus(),
        dispose() {
          view.off('tap', tap);
          view.off(valueEvent, changed);
          root.removeChild(view);
        },
        update(props) {
          current = props;
          updating = true;
          try {
            const { x, y, width, height } = props.bounds;
            const scale = sceneToHost(root, getRenderer);
            view.marginLeft = x * scale;
            view.marginTop = y * scale;
            view.width = width * scale;
            view.height = height * scale;
            view.accessibilityLabel = props.label;
            view.isEnabled = !props.disabled;
            if (kind === 'label' || kind === 'button') view.text = props.label;
            if (kind === 'switch') view.checked = !!props.value;
            if (kind === 'slider') {
              view.minValue = props.min ?? 0;
              view.maxValue = props.max ?? 100;
              view.value = props.value ?? 0;
            }
            if (kind === 'progress') {
              view.maxValue = props.max ?? 100;
              view.value = props.value ?? 0;
            }
          } finally {
            updating = false;
          }
        },
      };
    },
  };
}
