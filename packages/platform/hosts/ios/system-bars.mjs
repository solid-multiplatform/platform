import { GridLayout } from '@nativescript/core';
import { IOSHelper } from '@nativescript/core/ui/core/view';

// UIKit queries these preferences on the root view controller. Keep the
// NativeScript layout controller so it still measures and attaches our view.
let SceneController;
export function createPhoneRoot() {
  SceneController ??= IOSHelper.UILayoutViewController.extend(
    {
      get prefersStatusBarHidden() {
        return this.sceneStatusHidden ?? false;
      },
      get prefersHomeIndicatorAutoHidden() {
        return this.sceneHomeHidden ?? false;
      },
    },
    { name: 'SolidPhoneSceneController' },
  );
  const root = new GridLayout();
  const controller = SceneController.new();
  controller.owner = new WeakRef(root);
  root.viewController = controller;
  return root;
}

export function phoneSystemBars(root) {
  return {
    apply({ statusBar, navigationBar }) {
      const controller = root.viewController;
      const content = root.statusBarStyle;
      const statusHidden = controller.sceneStatusHidden;
      const homeHidden = controller.sceneHomeHidden;
      const update = (glyphs, hideStatus, hideHome) => {
        if (statusBar?.content !== undefined) root.statusBarStyle = glyphs;
        if (statusBar?.hidden !== undefined) {
          controller.sceneStatusHidden = hideStatus;
          controller.setNeedsStatusBarAppearanceUpdate();
        }
        if (navigationBar?.hidden !== undefined) {
          controller.sceneHomeHidden = hideHome;
          controller.setNeedsUpdateOfHomeIndicatorAutoHidden();
        }
      };
      update(statusBar?.content, statusBar?.hidden, navigationBar?.hidden);
      return () => update(content, statusHidden, homeHidden);
    },
  };
}
