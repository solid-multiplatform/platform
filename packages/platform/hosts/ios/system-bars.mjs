import { GridLayout } from '@nativescript/core';
import { IOSHelper } from '@nativescript/core/ui/core/view';

// Keep NativeScript's layout controller intact. A native UIKit container
// answers the window preferences and embeds that controller as its child.
let SceneController;
class PhoneGrid extends GridLayout {
  initNativeView() {
    super.initNativeView();
    this.contentController.view.addSubview(this.ios);
  }
}
export function createPhoneRoot() {
  SceneController ??= UIViewController.extend(
    {
      viewDidLoad() {
        UIViewController.prototype.viewDidLoad.call(this);
        const content = this.contentController;
        this.addChildViewController(content);
        content.view.frame = this.view.bounds;
        content.view.autoresizingMask = 2 | 16;
        this.view.addSubview(content.view);
        content.didMoveToParentViewController(this);
      },
      get preferredStatusBarStyle() {
        return this.contentController.preferredStatusBarStyle;
      },
      get prefersStatusBarHidden() {
        return this.sceneStatusHidden ?? false;
      },
      get prefersHomeIndicatorAutoHidden() {
        return this.sceneHomeHidden ?? false;
      },
    },
    { name: 'SolidPhoneSceneController' },
  );
  const root = new PhoneGrid();
  const controller = SceneController.new();
  root.contentController = IOSHelper.UILayoutViewController.initWithOwner(
    new WeakRef(root),
  );
  controller.contentController = root.contentController;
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
