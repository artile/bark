// Keeps the Picture in Picture player over other apps' full-screen Spaces, as Safari's is
// (`src/engine/electron/floating-pip.ts` loads it into the main process). Chromium already floats the
// player over ordinary windows and puts it on every Space, but macOS shows a regular app's window on
// another app's full-screen Space only when it is a non-activating panel allowed there. Electron gives no
// handle to the player's window, so this finds it as it appears and makes it such a panel the way
// Electron's own `ElectronNSPanel` (a `BrowserWindow` of type `panel`) is one: its style mask reports
// `NSWindowStyleMaskNonactivatingPanel`, and its Spaces behaviour always includes full-screen ones.
//
// It must be one before it first comes on screen: the window server takes a window's kind as it is first
// ordered in, and a window made a panel after that shows only on a full-screen Space created while it was
// up, not on one switched to. Chromium gives the player its level before showing it, so that is where it
// is caught.
//
// The player's window is already observed (Key-Value Observing gave it a class of its own), so its class
// cannot be swapped for a subclass. Its class's methods are wrapped instead, and the wrappers change
// only windows marked as the player.
//
// Loading the Node-API module starts the watch. It declares the entry points Node
// looks for instead of including Node's headers, which the build does not have.
#import <AppKit/AppKit.h>
#import <objc/runtime.h>

typedef struct napi_env__* napi_env;
typedef struct napi_value__* napi_value;

static const NSWindowCollectionBehavior kJoinsFullScreen =
	NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary;

static char kFloatingKey;
static NSMutableSet<Class>* gWrapped;

static BOOL IsFloating(id window) { return objc_getAssociatedObject(window, &kFloatingKey) != nil; }

// The player is one of Chromium's own views windows (a `BrowserWindow` is Electron's subclass of them) at
// the floating level, the level Chromium gives Picture in Picture and Document Picture in Picture.
static BOOL IsPictureInPicture(NSWindow* window) {
	Class chromium = NSClassFromString(@"NativeWidgetMacNSWindow");
	Class electron = NSClassFromString(@"ElectronNSWindow");
	return chromium != nil && [window isKindOfClass:chromium] &&
		(electron == nil || ![window isKindOfClass:electron]) && [window level] == NSFloatingWindowLevel;
}

// Replaces the class's method for the selector, its own or the one it inherits, with what the block makes
// of the method it replaces.
static void Wrap(Class cls, SEL selector, id (^make)(IMP original)) {
	Method method = class_getInstanceMethod(cls, selector);
	if (method == nil) return;
	IMP wrapper = imp_implementationWithBlock(make(method_getImplementation(method)));
	if (!class_addMethod(cls, selector, wrapper, method_getTypeEncoding(method)))
		method_setImplementation(method, wrapper);
}

static void WrapOnce(Class cls) {
	if ([gWrapped containsObject:cls]) return;
	[gWrapped addObject:cls];

	SEL styleMask = @selector(styleMask);
	Wrap(cls, styleMask, ^id(IMP original) {
		return ^NSWindowStyleMask(id self) {
			NSWindowStyleMask mask = ((NSWindowStyleMask(*)(id, SEL))original)(self, styleMask);
			return IsFloating(self) ? mask | NSWindowStyleMaskNonactivatingPanel : mask;
		};
	});

	// A plain window takes no panel bit, so it stays out of the style Chromium sets.
	SEL setStyleMask = @selector(setStyleMask:);
	Wrap(cls, setStyleMask, ^id(IMP original) {
		return ^(id self, NSWindowStyleMask mask) {
			((void (*)(id, SEL, NSWindowStyleMask))original)(
				self, setStyleMask, IsFloating(self) ? mask & ~NSWindowStyleMaskNonactivatingPanel : mask);
		};
	});

	SEL isNonactivatingPanel = NSSelectorFromString(@"_isNonactivatingPanel");
	Wrap(cls, isNonactivatingPanel, ^id(IMP original) {
		return ^BOOL(id self) {
			return IsFloating(self) || ((BOOL(*)(id, SEL))original)(self, isNonactivatingPanel);
		};
	});

	// Joining every Space excludes moving to the active one: AppKit throws when a window asks for both.
	SEL setBehavior = @selector(setCollectionBehavior:);
	Wrap(cls, setBehavior, ^id(IMP original) {
		return ^(id self, NSWindowCollectionBehavior behavior) {
			NSWindowCollectionBehavior floating =
				(behavior & ~NSWindowCollectionBehaviorMoveToActiveSpace) | kJoinsFullScreen;
			((void (*)(id, SEL, NSWindowCollectionBehavior))original)(
				self, setBehavior, IsFloating(self) ? floating : behavior);
		};
	});
}

static void Float(NSWindow* window) {
	if (IsFloating(window)) return;
	WrapOnce(object_getClass(window));
	objc_setAssociatedObject(window, &kFloatingKey, @YES, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
	[window setCollectionBehavior:[window collectionBehavior]];
}

// A modifier release is a flagsChanged event on macOS and may not reach Chromium as
// a keyUp when focus moves to an overlay. Read only Control, without a keyboard monitor.
typedef struct napi_callback_info__* napi_callback_info;
extern "C" int napi_get_boolean(napi_env, bool, napi_value*);
extern "C" int napi_create_function(napi_env, const char*, size_t, napi_value (*)(napi_env,napi_callback_info), void*, napi_value*);
extern "C" int napi_set_named_property(napi_env, napi_value, const char*, napi_value);

static napi_value ControlDown(napi_env env, napi_callback_info) {
	napi_value result;
	napi_get_boolean(env, ([NSEvent modifierFlags] & NSEventModifierFlagControl) != 0, &result);
	return result;
}

extern "C" __attribute__((visibility("default"))) napi_value napi_register_module_v1(napi_env env, napi_value exports) {
	napi_value control;
	if (napi_create_function(env, "controlDown", 11, ControlDown, nullptr, &control) == 0)
		napi_set_named_property(env, exports, "controlDown", control);
	gWrapped = [NSMutableSet set];
	// Every one of Chromium's windows takes its level through its base class, before it is shown.
	Class chromium = NSClassFromString(@"NativeWidgetMacNSWindow");
	if (chromium == nil) return exports;
	SEL setLevel = @selector(setLevel:);
	Wrap(chromium, setLevel, ^id(IMP original) {
		return ^(NSWindow* self, NSWindowLevel level) {
			((void (*)(id, SEL, NSWindowLevel))original)(self, setLevel, level);
			if (IsPictureInPicture(self)) Float(self);
		};
	});
	return exports;
}
