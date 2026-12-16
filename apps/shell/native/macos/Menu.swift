import AppKit
import BarkHost

// Bark sends the full menu whenever it changes. A selection returns as app-action to
// rune/Rune.ts, where Bark routes the action to the focused window.
//
// A shortcut is shown beside its action, but the keyboard's are `shortcut`'s in `AppHost.swift`, which
// takes each key first: the menu bar never runs an action from a key, so none runs twice, and a key
// that monitor leaves (in a Little Arc, say) stays the page's. AppKit's own items (Copy, Hide, Quit,
// Minimize) keep their keys.

private enum Picked {
  case action(String)
  case select(String, Int)
}

private final class Choice: NSObject {
  let picked: Picked
  let enabled: Bool
  init(_ picked: Picked, enabled: Bool) {
    self.picked = picked
    self.enabled = enabled
  }
}

/// A shortcut as macOS writes it (`⇧⌘C`) as AppKit's key and modifiers, or `nil` for none.
func menuKey(_ glyphs: String?) -> (key: String, modifiers: NSEvent.ModifierFlags)? {
  guard let glyphs, !glyphs.isEmpty else { return nil }
  var modifiers: NSEvent.ModifierFlags = []
  var key = ""
  for glyph in glyphs {
    switch glyph {
    case "⌃": modifiers.insert(.control)
    case "⌥": modifiers.insert(.option)
    case "⇧": modifiers.insert(.shift)
    case "⌘": modifiers.insert(.command)
    case "⇥": key = "\t"
    case "⌫": key = "\u{8}"
    case "↩": key = "\r"
    case "␣": key = " "
    case "⎋": key = "\u{1b}"
    case "⌦": key = String(Character(UnicodeScalar(NSDeleteFunctionKey)!))
    case "↑": key = String(Character(UnicodeScalar(NSUpArrowFunctionKey)!))
    case "↓": key = String(Character(UnicodeScalar(NSDownArrowFunctionKey)!))
    case "←": key = String(Character(UnicodeScalar(NSLeftArrowFunctionKey)!))
    case "→": key = String(Character(UnicodeScalar(NSRightArrowFunctionKey)!))
    default: key = String(glyph).lowercased()
    }
  }
  return key.isEmpty ? nil : (key, modifiers)
}

/// What AppKit does itself for each of the shell's roles, sent along the responder chain.
private let roles: [String: Selector] = [
  "about": #selector(NSApplication.orderFrontStandardAboutPanel(_:)),
  "hide": #selector(NSApplication.hide(_:)),
  "hideOthers": #selector(NSApplication.hideOtherApplications(_:)),
  "unhide": #selector(NSApplication.unhideAllApplications(_:)),
  "quit": #selector(NSApplication.terminate(_:)),
  "undo": Selector(("undo:")),
  "redo": Selector(("redo:")),
  "cut": #selector(NSText.cut(_:)),
  "copy": #selector(NSText.copy(_:)),
  "paste": #selector(NSText.paste(_:)),
  "pasteAndMatchStyle": #selector(NSTextView.pasteAsPlainText(_:)),
  "delete": #selector(NSText.delete(_:)),
  "selectAll": #selector(NSText.selectAll(_:)),
  "startSpeaking": #selector(NSTextView.startSpeaking(_:)),
  "stopSpeaking": #selector(NSTextView.stopSpeaking(_:)),
  "minimize": #selector(NSWindow.performMiniaturize(_:)),
  "zoom": #selector(NSWindow.performZoom(_:)),
  "front": #selector(NSApplication.arrangeInFront(_:)),
]

public final class AppMenu: NSObject, NSMenuItemValidation {
  public static let shared = AppMenu()

  /// Puts up the menus the shell sent (`appMenu`), in place of those there were.
  public func install(_ cmd: Object) {
    let bar = NSMenu(title: "Main Menu")
    for menu in cmd["menus"] as? [Object] ?? [] {
      let title = menu["title"] as? String ?? ""
      let built = NSMenu(title: title)
      fill(built, menu["items"] as? [Object] ?? [])
      let holder = NSMenuItem(title: title, action: nil, keyEquivalent: "")
      holder.submenu = built
      bar.addItem(holder)
      switch menu["special"] as? String {
      case "window": NSApp.windowsMenu = built
      case "help": NSApp.helpMenu = built
      default: break
      }
    }
    NSApp.mainMenu = bar
  }

  private func fill(_ menu: NSMenu, _ items: [Object]) {
    for item in items {
      let title = item["title"] as? String ?? ""
      switch item["kind"] as? String {
      case "separator": menu.addItem(.separator())
      case "submenu":
        let holder = NSMenuItem(title: title, action: nil, keyEquivalent: "")
        let submenu = NSMenu(title: title)
        fill(submenu, item["items"] as? [Object] ?? [])
        holder.submenu = submenu
        menu.addItem(holder)
      case "role":
        let name = item["role"] as? String ?? ""
        if name == "services" {
          let holder = NSMenuItem(title: title, action: nil, keyEquivalent: "")
          let services = NSMenu(title: title)
          holder.submenu = services
          NSApp.servicesMenu = services
          menu.addItem(holder)
        } else if let action = roles[name] {
          menu.addItem(shown(NSMenuItem(title: title, action: action, keyEquivalent: ""), item))
        }
      case "action":
        guard let action = item["action"] as? String else { continue }
        menu.addItem(chosen(title, .action(action), item))
      case "select":
        guard let target = item["target"] as? String, let index = item["index"] as? Int else {
          continue
        }
        let entry = chosen(title, .select(target, index), item)
        entry.state = item["checked"] as? Bool == true ? .on : .off
        menu.addItem(entry)
      default: break
      }
    }
  }

  private func chosen(_ title: String, _ picked: Picked, _ item: Object) -> NSMenuItem {
    let entry = NSMenuItem(title: title, action: #selector(choose(_:)), keyEquivalent: "")
    entry.target = self
    entry.representedObject = Choice(picked, enabled: item["enabled"] as? Bool ?? true)
    return shown(entry, item)
  }

  private func shown(_ entry: NSMenuItem, _ item: Object) -> NSMenuItem {
    if let (key, modifiers) = menuKey(item["shortcut"] as? String) {
      entry.keyEquivalent = key
      entry.keyEquivalentModifierMask = modifiers
    }
    return entry
  }

  /// Whether Bark's item can be chosen: as the shell said, and never by a key, which is the keyboard
  /// monitor's to run or to leave to the page (`shortcut` in `AppHost.swift`).
  public func validateMenuItem(_ item: NSMenuItem) -> Bool {
    guard let choice = item.representedObject as? Choice else { return true }
    if NSApp.currentEvent?.type == .keyDown { return false }
    return choice.enabled
  }

  @objc private func choose(_ sender: NSMenuItem) {
    guard let choice = sender.representedObject as? Choice else { return }
    switch choice.picked {
    case .action(let action): FileHandle.standardOutput.write(Data("app-action \(action)\n".utf8))
    case .select(let target, let index):
      FileHandle.standardOutput.write(Data("select-at \(target) \(index)\n".utf8))
    }
  }
}
