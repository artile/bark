import BarkHost
import AppKit
import QuartzCore

extension NSColor {
  /// `#rrggbb` or `#rrggbbaa`, as the shell's colour roles are written.
  fileprivate convenience init(_ hex: String) {
    let digits = hex.dropFirst()
    let n = UInt32(digits, radix: 16) ?? 0
    let rgb = digits.count > 6 ? n >> 8 : n
    self.init(
      srgbRed: CGFloat(rgb >> 16) / 255, green: CGFloat((rgb >> 8) & 255) / 255,
      blue: CGFloat(rgb & 255) / 255, alpha: digits.count > 6 ? CGFloat(n & 255) / 255 : 1)
  }
}

// The glyphs are compiled into the Rune binary, which hands one over during the driver's `glyph`.
private var handedGlyph: String?
@_cdecl("bark_glyph")
public func receiveGlyph(_ svg: UnsafePointer<CChar>) { handedGlyph = String(cString: svg) }

/// One of Bark's glyphs in one ink, as the web masks it (`.icon`).
private final class GlyphView: NSView {
  private static var drawn = [String: NSImage]()
  var tint = NSColor.black { didSet { needsDisplay = true } }
  var glyph = "" {
    didSet {
      guard glyph != oldValue else { return }
      needsDisplay = true
      if Self.drawn[glyph] != nil || glyph.isEmpty { return }
      handedGlyph = nil
      _ = driver(0, Unmanaged.passUnretained(self).toOpaque(), "glyph", 0, 0, 0, "icon-" + glyph)
      Self.drawn[glyph] = handedGlyph.flatMap { NSImage(data: Data($0.utf8)) }
    }
  }
  override func draw(_ dirtyRect: NSRect) {
    guard let image = Self.drawn[glyph], let context = NSGraphicsContext.current?.cgContext
    else { return }
    // On its own, so the ink lands on the glyph alone whatever is already drawn beneath.
    context.beginTransparencyLayer(auxiliaryInfo: nil)
    image.draw(in: bounds)
    tint.set()
    bounds.fill(using: .sourceIn)
    context.endTransparencyLayer()
  }
}

/// The web's `--ease-out`.
private let easeOut = CAMediaTimingFunction(controlPoints: 0.32, 0.72, 0, 1)

extension CALayer {
  /// `scale`, turned by `angle` and moved by `shift`, about `origin` in the layer's own points,
  /// wherever its anchor point is: a view's layer keeps the anchor AppKit gave it.
  fileprivate func pose(
    scale: CGFloat, about origin: CGPoint, shift: CGPoint = .zero, angle: CGFloat = 0
  ) -> NSValue {
    let x = origin.x - anchorPoint.x * bounds.width
    let y = origin.y - anchorPoint.y * bounds.height
    var pose = CATransform3DMakeTranslation(x + shift.x, y + shift.y, 0)
    pose = CATransform3DRotate(pose, angle, 0, 0, 1)
    pose = CATransform3DScale(pose, scale, scale, 1)
    return NSValue(caTransform3D: CATransform3DTranslate(pose, -x, -y, 0))
  }

  /// Only the confirmation badge pops. The leading icon stays still.
  fileprivate func pop(_ duration: Double, after delay: Double, key: String, screen: NSScreen?) {
    let centre = CGPoint(x: bounds.midX, y: bounds.midY)
    let turn = CAKeyframeAnimation(keyPath: "transform")
    turn.values = [CGFloat(0.65), 1.09, 1].map { pose(scale: $0, about: centre) }
    turn.keyTimes = [0, 0.65, 1]
    turn.timingFunctions = [easeOut, easeOut]
    let show = CAKeyframeAnimation(keyPath: "opacity")
    show.values = [0, 1, 1]
    show.keyTimes = [0, 0.3, 1]
    let pop = CAAnimationGroup()
    pop.animations = [turn, show]
    pop.duration = duration
    pop.beginTime = CACurrentMediaTime() + delay
    pop.fillMode = .backwards
    pop.matchDisplay(screen)
    add(pop, forKey: key)
  }
}

// A sibling of the web surfaces, so even a toast over a link leaves the link clickable.
// AppKit composites the spring and the rolling number without waking the shell renderer.
// Every size, colour and beat is the web's (`.toast*` in `styles.css`).
final class ToastSurface: NSView {
  private let pill = NSView()
  private let edge = CALayer()
  private let tint = CAGradientLayer()
  private let icon = GlyphView()
  private let check = NSView()
  private let dot = CALayer()
  private let tick = GlyphView()
  private let label = NSTextField(labelWithString: "")
  private var current: Int?
  private var zoom: Int?
  weak var surface: NSView?
  private var anchor: NSView?
  private var reduced: Bool { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  /// Where the pill grows from and shrinks to: its foot, or for the zoom readout, which drops
  /// from the page's top right corner, that corner.
  private var origin: CGPoint {
    zoom == nil
      ? CGPoint(x: pill.bounds.midX, y: 0) : CGPoint(x: pill.bounds.maxX, y: pill.bounds.maxY)
  }

  override init(frame: NSRect) {
    super.init(frame: frame)
    isHidden = true
    wantsLayer = true
    pill.wantsLayer = true
    // `0 4px 12px rgb(0 0 0 / 14%)`: a CSS blur is twice Core Animation's radius.
    pill.layer?.shadowOpacity = 0.14
    pill.layer?.shadowRadius = 6
    pill.layer?.shadowOffset = CGSize(width: 0, height: -4)
    edge.borderWidth = 0.5
    tint.borderWidth = 0.5
    tint.startPoint = CGPoint(x: 0.5, y: 1)
    tint.endPoint = CGPoint(x: 0.5, y: 0)
    for layer in [edge, tint] {
      layer.cornerCurve = .continuous
      pill.layer?.addSublayer(layer)
    }
    addSubview(pill)
    for view in [label, icon, check] {
      view.wantsLayer = true
      pill.addSubview(view)
    }
    // An 11 point disc in the accent, ringed by 1.5 points of the pill's own colour.
    check.layer?.cornerRadius = 7
    dot.frame = NSRect(x: 1.5, y: 1.5, width: 11, height: 11)
    dot.cornerRadius = 5.5
    check.layer?.addSublayer(dot)
    tick.wantsLayer = true
    tick.frame = NSRect(x: 2.5, y: 2.5, width: 9, height: 9)
    tick.glyph = "check"
    check.addSubview(tick)
    setAccessibilityElement(true)
    setAccessibilityRole(.staticText)
  }

  required init?(coder: NSCoder) { nil }

  func place() {
    guard !isHidden, current != nil, let anchor, let parent = superview else { return }
    // The parked overlay still receives the shell's exact active-split or page toast bounds.
    frame = parent.convert(anchor.frame, from: surface)
    let compact = zoom != nil
    let height: CGFloat = compact ? 32 : 40
    let (left, gap, right): (CGFloat, CGFloat, CGFloat) = compact ? (10, 6, 12) : (12, 8, 14)
    let words = ceil(label.attributedStringValue.size().width)
    let width = min(bounds.width - 32, left + 18 + gap + words + right)
    let x = compact ? bounds.width - 16 - width : (bounds.width - width) / 2
    pill.frame = NSRect(x: round(x), y: 16, width: width, height: height)
    let radius: CGFloat = compact ? 10 : 12
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    tint.frame = pill.bounds
    tint.cornerRadius = radius
    edge.frame = pill.bounds.insetBy(dx: -0.5, dy: -0.5)
    edge.cornerRadius = radius + 0.5
    pill.layer?.shadowPath = CGPath(
      roundedRect: pill.bounds, cornerWidth: radius, cornerHeight: radius, transform: nil)
    CATransaction.commit()
    // The glyph is 16 points in a box of 18, with the check on the box's lower right corner.
    let box = NSRect(x: left, y: (height - 18) / 2, width: 18, height: 18)
    icon.frame = box.insetBy(dx: 1, dy: 1)
    check.frame = NSRect(x: box.maxX + 4 - 11 - 1.5, y: box.minY - 3 - 1.5, width: 14, height: 14)
    // A label keeps two points clear of its words on either side.
    let line = label.intrinsicContentSize.height
    label.frame = NSRect(
      x: box.maxX + gap - 2, y: floor((height - line) / 2), width: width - box.maxX - gap - right + 4,
      height: line)
  }

  private func stopMotion() {
    for view in [pill, label, icon, check, tick] { view.layer?.removeAllAnimations() }
    tick.layer?.mask = nil
  }
  func updateMotion() {
    if reduced {
      stopMotion()
      isHidden = current == nil
    }
  }

  private func leave() {
    guard let layer = pill.layer else { return }
    let from = layer.presentation() ?? layer
    CATransaction.begin()
    CATransaction.setCompletionBlock { [weak self] in
      if self?.current == nil { self?.isHidden = true }
    }
    let fade = CABasicAnimation(keyPath: "opacity")
    fade.fromValue = from.opacity
    fade.toValue = 0
    fade.timingFunction = CAMediaTimingFunction(name: .easeOut)
    var exits: [CAAnimation] = [fade]
    // With motion reduced it only fades.
    if !reduced {
      let sink = CABasicAnimation(keyPath: "transform")
      sink.fromValue = NSValue(caTransform3D: from.transform)
      sink.toValue = layer.pose(
        scale: 0.96, about: origin, shift: CGPoint(x: 0, y: zoom == nil ? -4 : 4))
      sink.timingFunction = easeOut
      exits.append(sink)
    }
    let exit = CAAnimationGroup()
    exit.animations = exits
    exit.duration = 0.14
    exit.fillMode = .forwards
    exit.isRemovedOnCompletion = false
    exit.matchDisplay(window?.screen)
    layer.removeAnimation(forKey: "rise")
    layer.add(exit, forKey: "exit")
    CATransaction.commit()
  }

  func update(_ cmd: Object) {
    guard let id = cmd["serial"] as? Int, let text = cmd["text"] as? String,
      let page = cmd["overlay"] as? Int, let view = surfaces[page]
    else {
      let leaving = current != nil
      current = nil
      anchor = nil
      if cmd["interrupt"] as? Bool == true {
        stopMotion()
        isHidden = true
      } else if leaving {
        leave()
      }
      return
    }
    let fresh = id != current
    let previous = zoom
    current = id
    anchor = view
    zoom = cmd["zoom"] as? Int
    func color(_ role: String, _ fallback: String) -> NSColor {
      NSColor(cmd[role] as? String ?? fallback)
    }
    let ink = color("ink", "#2c1a11")
    let dark = cmd["dark"] as? Bool == true
    let foot = color("bottom", "#fbeee3f7")
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    // `--site-surface-*` under `--site-rim` and `--site-edge`.
    tint.colors = [color("top", "#fff9f3f7").cgColor, foot.cgColor]
    // Both in the theme's colour, as the shell sends them; Bark's own where it sends none.
    tint.borderColor = color("rim", dark ? "#ffe2d033" : "#ffffffd9").cgColor
    edge.borderColor = color("edge", dark ? "#00000080" : "#421e0c33").cgColor
    check.layer?.backgroundColor = foot.cgColor
    dot.backgroundColor = color("accent", "#167247").cgColor
    CATransaction.commit()
    icon.glyph = cmd["glyph"] as? String ?? ""
    icon.tint = color("muted", "#2c1a11ad")
    tick.tint = color("palette", "#ffffff")
    // A toast that says something failed has nothing to tick.
    check.isHidden = zoom != nil || cmd["failed"] as? Bool == true
    label.font =
      zoom == nil
      ? .systemFont(ofSize: 13, weight: .medium)
      : .monospacedDigitSystemFont(ofSize: 13, weight: .medium)
    label.textColor = ink
    label.lineBreakMode = .byTruncatingTail
    if !reduced && !fresh, let zoom, let previous, zoom != previous {
      let roll = CATransition()
      roll.type = .push
      roll.subtype = zoom > previous ? .fromTop : .fromBottom
      roll.duration = 0.23
      roll.timingFunction = CAMediaTimingFunction(name: .easeOut)
      roll.matchDisplay(window?.screen)
      label.layer?.add(roll, forKey: "number")
    }
    label.stringValue = text
    let announcement = zoom == nil ? text : "Zoom " + text
    setAccessibilityLabel(announcement)
    if fresh || previous != zoom, let window {
      NSAccessibility.post(
        element: window, notification: .announcementRequested,
        userInfo: [
          .announcement: announcement, .priority: NSAccessibilityPriorityLevel.medium.rawValue,
        ])
    }
    isHidden = false
    place()
    guard fresh, let layer = pill.layer else { return }
    stopMotion()
    let screen = window?.screen
    let fade = CABasicAnimation(keyPath: "opacity")
    fade.fromValue = 0
    fade.toValue = 1
    fade.duration = 0.105
    fade.timingFunction = CAMediaTimingFunction(name: .easeOut)
    fade.matchDisplay(screen)
    layer.add(fade, forKey: "fade")
    // With motion reduced the pill only fades in, and nothing on it moves.
    guard !reduced else { return }
    let rise = CAKeyframeAnimation(keyPath: "transform")
    let rest = NSValue(caTransform3D: CATransform3DIdentity)
    if zoom == nil {
      rise.values = [
        layer.pose(scale: 0.955, about: origin, shift: CGPoint(x: 0, y: -9)),
        layer.pose(scale: 1.005, about: origin, shift: CGPoint(x: 0, y: 0.75)),
        rest,
      ]
      rise.keyTimes = [0, 0.6, 1]
      rise.timingFunctions = [easeOut, easeOut]
      rise.duration = 0.32
    } else {
      rise.values = [layer.pose(scale: 0.955, about: origin, shift: CGPoint(x: 0, y: 8)), rest]
      rise.timingFunctions = [easeOut]
      rise.duration = 0.23
    }
    rise.matchDisplay(screen)
    layer.add(rise, forKey: "rise")
    guard zoom == nil else { return }
    check.layer?.pop(0.21, after: 0.095, key: "check", screen: screen)
    // The check draws itself from its left once the disc has landed: the short stroke, then
    // the long one.
    let pen = CALayer()
    pen.backgroundColor = NSColor.black.cgColor
    pen.anchorPoint = .zero
    pen.frame = tick.bounds
    tick.layer?.mask = pen
    let draw = CAKeyframeAnimation(keyPath: "bounds.size.width")
    draw.values = [0, tick.bounds.width * 0.45, tick.bounds.width]
    draw.keyTimes = [0, 0.4, 1]
    draw.timingFunctions = [easeOut, easeOut]
    draw.duration = 0.155
    draw.beginTime = CACurrentMediaTime() + 0.145
    draw.fillMode = .backwards
    draw.matchDisplay(screen)
    pen.add(draw, forKey: "draw")
    let words = CABasicAnimation(keyPath: "opacity")
    words.fromValue = 0
    words.toValue = 1
    words.duration = 0.12
    words.timingFunction = easeOut
    words.beginTime = CACurrentMediaTime() + 0.03
    words.fillMode = .backwards
    words.matchDisplay(screen)
    label.layer?.add(words, forKey: "words")
  }

  func probe() -> String {
    if isHidden { return "hidden" }
    guard pill.frame.width > 0, bounds.contains(pill.frame), window != nil,
      superview?.bounds.contains(convert(pill.frame, to: superview)) == true,
      hitTest(.zero) == nil
    else { return "invalid" }
    let keys =
      (pill.layer?.animationKeys() ?? []) + (label.layer?.animationKeys() ?? [])
      + (check.layer?.animationKeys() ?? [])
    return label.stringValue + " " + (reduced ? "reduced " : "") + keys.joined(separator: ",")
  }
}
