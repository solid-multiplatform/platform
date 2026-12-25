import { GridLayout, Utils } from '@nativescript/core';
import { IOSHelper } from '@nativescript/core/ui/core/view';
import { keyControllerMethods } from './keys.ts';

// Keep NativeScript's layout controller intact. A native UIKit container
// answers the window preferences and embeds that controller as its child.
let SceneController;
class PhoneGrid extends GridLayout {
  initNativeView() {
    super.initNativeView();
    this.contentController.view.addSubview(this.ios);
  }

  // UILayoutViewController measures and lays out its owner inside the safe
  // area; with iosIgnoreSafeArea set (so native overlays are not double-inset),
  // expand the root itself to the controller's full bounds so the scene draws
  // edge-to-edge under the status bar and home indicator in every orientation.
  measure(widthMeasureSpec, heightMeasureSpec) {
    const bounds = this.contentController?.view?.bounds;
    if (bounds && bounds.size.width > 0 && bounds.size.height > 0) {
      const width = Utils.layout.round(
        Utils.layout.toDevicePixels(bounds.size.width),
      );
      const height = Utils.layout.round(
        Utils.layout.toDevicePixels(bounds.size.height),
      );
      super.measure(
        Utils.layout.makeMeasureSpec(width, Utils.layout.EXACTLY),
        Utils.layout.makeMeasureSpec(height, Utils.layout.EXACTLY),
      );
      return;
    }
    super.measure(widthMeasureSpec, heightMeasureSpec);
  }

  layout(left, top, right, bottom, setNative = true) {
    const bounds = this.contentController?.view?.bounds;
    if (bounds && bounds.size.width > 0 && bounds.size.height > 0) {
      super.layout(
        0,
        0,
        Utils.layout.round(Utils.layout.toDevicePixels(bounds.size.width)),
        Utils.layout.round(Utils.layout.toDevicePixels(bounds.size.height)),
        setNative,
      );
      return;
    }
    super.layout(left, top, right, bottom, setNative);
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
      // A hardware keyboard's presses come to the first responder: this
      // controller, which hands them to the key bridge (keys.ts).
      get canBecomeFirstResponder() {
        return true;
      },
      ...keyControllerMethods,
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

/**
 * `refresh` reads the window's insets again: hiding the status bar changes
 * no safe area on a notched phone, so nothing else would report it.
 */
export function phoneSystemBars(root, refresh = () => {}) {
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
          refresh();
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
