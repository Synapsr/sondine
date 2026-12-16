import SondineNotch
import SwiftUI
import UniformTypeIdentifiers

// The notch as an island, black like the camera housing, in the menu bar's
// system font whatever the appearance. Compact: her initial, or the call
// app's icon, left of the notch; « ? » and a dot, full while Sondine listens,
// right of it. Peek: the island grows down by one line, « Marie ? ».
// Announce: a call that starts, with its switch, or a card (a call that
// ended, a forgotten pause), with its buttons. Open (the pointer resting on
// it, or a click when the user chose so): the call and its switch, its
// recording's buttons, a drop zone for the conversation's context, the
// people suggested by name (each opens her page), and two small buttons that
// quiet it (ADR 053). Drop: a file dragged toward the island, or what a drop or ⌘V
// did; one dashed zone. One shape morphs between the five; its content fades
// and scales in from the top (GUI.md's popup scale), at its final width, so
// the island uncovers it from the middle and nothing in it slides; Reduce
// Motion turns both off. Annotate: while the call's annotation films or waits
// paused (ADR 065), the island rests one row taller than compact, with Hex's
// capsule controls: the time, the pen and ✕; the announced and the open
// island carry the same row on top, at the same place.

private let secondary = Color.white.opacity(0.55)
private let monogramSize: CGFloat = 20

enum IslandState: Equatable {
    case compact, peek, announce, open, drop, annotate
}

struct IslandView: View {
    let model: NotchModel
    let act: (NotchAction) -> Void

    var body: some View {
        let size = model.size
        ZStack(alignment: .top) {
            IslandShape(ear: NotchGeometry.ear, bottom: model.bottomRadius)
                .fill(.black)
                .frame(width: size.width + 2 * NotchGeometry.ear, height: size.height)
            if let show = model.show {
                content(show)
                    .frame(width: size.width, height: size.height, alignment: .top)
                    .clipShape(UnevenRoundedRectangle(bottomLeadingRadius: model.bottomRadius, bottomTrailingRadius: model.bottomRadius))
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    }

    @ViewBuilder
    private func content(_ show: NotchShow) -> some View {
        let first = show.people.first
        VStack(spacing: 0) {
            // The menu bar's band, the notch in its middle.
            HStack(spacing: 0) {
                Group {
                    if model.state == .compact || model.state == .peek || model.state == .annotate {
                        if let first {
                            Monogram(text: first.monogram)
                                .transition(.opacity)
                        } else if let call = show.call {
                            AppGlyph(icon: call.icon, monogram: call.monogram, size: monogramSize)
                                .transition(.opacity)
                        }
                    }
                }
                .frame(width: NotchGeometry.wing)
                Color.clear.frame(width: model.notchWidth)
                Group {
                    if model.state == .compact || model.state == .annotate {
                        HStack(spacing: 4) {
                            if first != nil {
                                Text(verbatim: "?")
                                    .font(.system(size: 13, weight: .semibold))
                                    .foregroundStyle(secondary)
                            }
                            if let call = show.call { ListeningDot(on: call.on) }
                        }
                        .transition(.opacity)
                    }
                }
                .frame(width: NotchGeometry.wing)
            }
            .frame(height: model.notchHeight)
            switch model.state {
            case .compact:
                EmptyView()
            case .peek:
                Text(first?.label ?? "")
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(Color.white)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .padding(.horizontal, NotchGeometry.peekPadding)
                    .frame(height: NotchGeometry.peekLine - 4, alignment: .center)
                    .transition(.appear)
            case .annotate:
                if let annotation = show.call?.annotation {
                    AnnotateContent(annotation: annotation, confirming: model.confirmingDiscard, act: act)
                        .frame(width: model.contentWidth)
                        .transition(.appear)
                }
            case .announce:
                AnnounceContent(show: show, confirming: model.confirmingDiscard, act: act)
                    .frame(width: model.contentWidth)
                    .transition(.appear)
            case .open:
                OpenContent(show: show, drop: model.drop.status, targeted: model.dropTargeted, confirming: model.confirmingDiscard, act: act)
                    .frame(width: model.contentWidth)
                    .transition(.appear)
            case .drop:
                DropContent(context: show.context, status: model.drop.status, targeted: model.dropTargeted)
                    .frame(width: model.contentWidth)
                    .transition(.appear)
            }
        }
        .contentShape(Rectangle())
        .onTapGesture { if model.state != .open, show.card == nil { act(.open) } }
        .onDrop(of: IslandDrop.types, delegate: IslandDrop(takes: show.context != nil, act: act))
        .accessibilityElement(children: holdsControls ? .contain : .ignore)
        .accessibilityLabel(holdsControls ? "" : label(show))
        .accessibilityAddTraits(holdsControls ? [] : .isButton)
    }

    private var holdsControls: Bool { model.state == .open || model.state == .announce || model.state == .annotate }

    private func label(_ show: NotchShow) -> String {
        [show.call.map { "\($0.title), \($0.detail)" }, show.people.first?.label]
            .compactMap { $0 }
            .joined(separator: ", ")
    }
}

/// Full while Sondine listens to the call, hollow while it does not.
struct ListeningDot: View {
    let on: Bool

    var body: some View {
        Circle()
            .strokeBorder(on ? Color.clear : secondary, lineWidth: 1.5)
            .background(Circle().fill(on ? Color.green : Color.clear))
            .frame(width: 7, height: 7)
    }
}

/// The app's icon, or its initial while main has none.
struct AppGlyph: View {
    let icon: Data?
    let monogram: String
    let size: CGFloat

    var body: some View {
        if let icon, let image = NSImage(data: icon) {
            Image(nsImage: image)
                .resizable()
                .interpolation(.high)
                .frame(width: size, height: size)
        } else {
            Text(monogram)
                .font(.system(size: size * 0.55, weight: .semibold))
                .foregroundStyle(Color.white)
                .frame(width: size, height: size)
                .background(RoundedRectangle(cornerRadius: size * 0.25).fill(Color.white.opacity(0.2)))
        }
    }
}

/// An app, two lines, and what sits at the end of them: the call's row, or a card's.
struct HeaderRow<Trailing: View>: View {
    let icon: Data?
    let monogram: String?
    let title: String
    let detail: String
    @ViewBuilder let trailing: Trailing

    var body: some View {
        HStack(spacing: 10) {
            if let monogram { AppGlyph(icon: icon, monogram: monogram, size: 26) }
            VStack(alignment: .leading, spacing: 1) {
                Text(title)
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Color.white)
                Text(detail)
                    .font(.system(size: 11))
                    .foregroundStyle(secondary)
            }
            .lineLimit(1)
            .truncationMode(.tail)
            .frame(maxWidth: .infinity, alignment: .leading)
            trailing
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
    }
}

/// The call going on, with its switch.
struct CallRow: View {
    let call: NotchCall
    let act: (NotchAction) -> Void

    var body: some View {
        HeaderRow(icon: call.icon, monogram: call.monogram, title: call.title, detail: call.detail) {
            // Drawn here: AppKit greys a switch in a window that is never key.
            Button { act(.toggle(!call.on)) } label: {
                Capsule()
                    .fill(call.on ? Color.green : Color.white.opacity(0.25))
                    .frame(width: 36, height: 21)
                    .overlay(alignment: call.on ? .trailing : .leading) {
                        Circle().fill(Color.white).padding(2)
                    }
                    .contentShape(Rectangle().inset(by: -8))
            }
            .buttonStyle(.plain)
            .accessibilityLabel(call.toggle)
            .accessibilityValue(call.on ? "1" : "0")
            .accessibilityAddTraits(.isToggle)
        }
    }
}

/// « Prévenez votre interlocuteur » under the call's row, aligned with its title: quiet, and
/// only where the island has grown or been opened, so it never comes back on its own.
struct ConsentLine: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.system(size: 11))
            .foregroundStyle(secondary)
            .lineLimit(1)
            .truncationMode(.tail)
            // The row's padding, the icon and its spacing.
            .padding(.leading, 8 + 26 + 10)
            .padding(.trailing, 8)
            .padding(.bottom, 2)
    }
}

/// Below the notch's band, unasked: the call that starts, or the card; also measured to size it.
struct AnnounceContent: View {
    let show: NotchShow
    var confirming = false
    let act: (NotchAction) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let call = show.call {
                if let annotation = call.annotation {
                    AnnotationRow(annotation: annotation, confirming: confirming, act: act)
                    NotchDivider()
                }
                CallRow(call: call, act: act)
                if let consent = call.consent { ConsentLine(text: consent) }
            } else if let card = show.card {
                HeaderRow(icon: card.icon, monogram: card.monogram, title: card.title, detail: card.detail) {}
                if !card.actions.isEmpty {
                    HStack(spacing: 6) {
                        ForEach(card.actions, id: \.kind) { action in
                            NotchButton(label: action.label) { act(.card(action)) }
                        }
                    }
                    .padding(.horizontal, 8)
                    .padding(.bottom, 2)
                }
            }
        }
        .padding(.horizontal, 10)
        .padding(.top, 4)
        .padding(.bottom, 10)
    }
}

/// A button as wide as its share of the row; a quiet one is smaller and greyer.
struct NotchButton: View {
    let label: String
    var quiet = false
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            Text(label)
                .font(.system(size: quiet ? 11 : 12, weight: .medium))
                .foregroundStyle(quiet && !hovering ? secondary : Color.white)
                .lineLimit(1)
                .truncationMode(.tail)
                .padding(.horizontal, 6)
                .frame(maxWidth: .infinity)
                .padding(.vertical, quiet ? 5 : 6)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .background(RoundedRectangle(cornerRadius: quiet ? 7 : 8).fill(Color.white.opacity(background)))
        .onHover { hovering = $0 }
    }

    private var background: Double {
        if quiet { hovering ? 0.14 : 0.07 } else { hovering ? 0.22 : 0.14 }
    }
}

/// Between the open island's groups.
struct NotchDivider: View {
    var body: some View {
        Rectangle()
            .fill(Color.white.opacity(0.12))
            .frame(height: 1)
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
    }
}

/// The island: straight sides, rounded bottom corners, and concave ears
/// where it meets the top of the screen. `rect` includes the ears.
struct IslandShape: Shape {
    var ear: CGFloat
    var bottom: CGFloat

    var animatableData: CGFloat {
        get { bottom }
        set { bottom = newValue }
    }

    func path(in rect: CGRect) -> Path {
        let left = rect.minX + ear
        let right = rect.maxX - ear
        let radius = min(bottom, (right - left) / 2, max(rect.height - ear, 0))
        var path = Path()
        path.move(to: CGPoint(x: rect.minX, y: rect.minY))
        path.addQuadCurve(to: CGPoint(x: left, y: rect.minY + ear), control: CGPoint(x: left, y: rect.minY))
        path.addLine(to: CGPoint(x: left, y: rect.maxY - radius))
        path.addQuadCurve(to: CGPoint(x: left + radius, y: rect.maxY), control: CGPoint(x: left, y: rect.maxY))
        path.addLine(to: CGPoint(x: right - radius, y: rect.maxY))
        path.addQuadCurve(to: CGPoint(x: right, y: rect.maxY - radius), control: CGPoint(x: right, y: rect.maxY))
        path.addLine(to: CGPoint(x: right, y: rect.minY + ear))
        path.addQuadCurve(to: CGPoint(x: rect.maxX, y: rect.minY), control: CGPoint(x: right, y: rect.minY))
        path.closeSubpath()
        return path
    }
}

struct Monogram: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.system(size: 11, weight: .semibold))
            .foregroundStyle(Color.white)
            .frame(width: monogramSize, height: monogramSize)
            .background(Circle().fill(Color.white.opacity(0.2)))
    }
}

/// The open island's rows, below the notch's band; also measured to size it.
struct OpenContent: View {
    let show: NotchShow
    let drop: NotchDropZone.Status
    let targeted: Bool
    var confirming = false
    let act: (NotchAction) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let call = show.call {
                if let annotation = call.annotation {
                    AnnotationRow(annotation: annotation, confirming: confirming, act: act)
                    NotchDivider()
                }
                CallRow(call: call, act: act)
                if let consent = call.consent { ConsentLine(text: consent) }
                if let episode = call.episode {
                    HStack(spacing: 6) {
                        NotchButton(label: episode.open) { act(.openEpisode(episode.episodeId)) }
                        NotchButton(label: episode.end) { act(.endEpisode(episode.episodeId)) }
                    }
                    .padding(.horizontal, 8)
                    .padding(.top, 4)
                    .padding(.bottom, 2)
                }
                if let context = show.context {
                    DropZone(context: context, status: drop, targeted: targeted, height: 44)
                        .padding(.top, 6)
                        .padding(.bottom, 2)
                }
                if !show.people.isEmpty { NotchDivider() }
            }
            ForEach(show.people, id: \.personId) { person in
                // Her name alone; the arrow says it opens her page in the app.
                NotchRow(action: { act(.openPerson(person.personId)) }) {
                    HStack(spacing: 8) {
                        Monogram(text: person.monogram)
                        Text(person.label)
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(Color.white)
                            .lineLimit(1)
                            .truncationMode(.tail)
                        Spacer(minLength: 4)
                        Chevron()
                            .stroke(secondary, style: StrokeStyle(lineWidth: 1.4, lineCap: .round, lineJoin: .round))
                            .frame(width: 5, height: 9)
                    }
                }
            }
            let quiet = quietActions
            if !quiet.isEmpty {
                NotchDivider()
                // Side by side, half the row each.
                HStack(spacing: 6) {
                    ForEach(quiet, id: \.label) { item in
                        NotchButton(label: item.label, quiet: true) { act(item.action) }
                    }
                }
                .padding(.horizontal, 8)
            }
        }
        .padding(.horizontal, 10)
        .padding(.top, 4)
        .padding(.bottom, 10)
    }

    /// « Masquer les personnes », « Ne plus prévenir »: what quiets the island.
    private var quietActions: [(label: String, action: NotchAction)] {
        var items: [(label: String, action: NotchAction)] = []
        if let dismiss = show.dismiss { items.append((dismiss.label, .dismiss(dismiss.callId))) }
        if let call = show.call { items.append((call.mute, .mute)) }
        return items
    }
}

/// The island at rest while an annotation films or waits paused: its row alone below the
/// notch's band, where the announced and the open island show it too; also measured to size it.
struct AnnotateContent: View {
    let annotation: NotchAnnotation
    let confirming: Bool
    let act: (NotchAction) -> Void

    var body: some View {
        AnnotationRow(annotation: annotation, confirming: confirming, act: act)
            .padding(.horizontal, 10)
            .padding(.top, 4)
            .padding(.bottom, 8)
    }
}

/// Hex's capsule controls (ADR 065): a red dot and the time while it films, « En pause » and
/// the time while paused; the pen, lit while on; ✕, which asks « Supprimer ? » before it throws
/// the annotation away. The time counts from the annotation's start, pauses included.
struct AnnotationRow: View {
    let annotation: NotchAnnotation
    let confirming: Bool
    let act: (NotchAction) -> Void

    var body: some View {
        HStack(spacing: 8) {
            HStack(spacing: 7) {
                if annotation.state == .filming {
                    Circle().fill(Color.red).frame(width: 8, height: 8)
                } else {
                    PauseMark().fill(secondary).frame(width: 8, height: 9)
                    Text(annotation.pause)
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(Color.white)
                        .lineLimit(1)
                }
                Text(annotation.began, style: .timer)
                    .font(.system(size: 12, weight: .medium).monospacedDigit())
                    .foregroundStyle(annotation.state == .filming ? Color.white : secondary)
                    .lineLimit(1)
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel(annotation.state == .filming ? annotation.title : "\(annotation.title), \(annotation.pause)")
            .frame(maxWidth: .infinity, alignment: .leading)
            Button { act(.annotationPen(!annotation.pen)) } label: {
                PenMark()
                    .stroke(annotation.pen ? Color.black : Color.white, style: StrokeStyle(lineWidth: 1.4, lineCap: .round, lineJoin: .round))
                    .frame(width: 12, height: 12)
                    .frame(width: 28, height: 24)
                    .background(Capsule().fill(annotation.pen ? Color.white : Color.white.opacity(0.14)))
                    .contentShape(Rectangle().inset(by: -4))
            }
            .buttonStyle(.plain)
            .accessibilityLabel(annotation.penLabel)
            .accessibilityValue(annotation.pen ? "1" : "0")
            .accessibilityAddTraits(.isToggle)
            Button { act(.annotationDiscard) } label: {
                Group {
                    if confirming {
                        Text(annotation.confirm)
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(Color.white)
                            .lineLimit(1)
                            .padding(.horizontal, 10)
                            .frame(height: 24)
                            .background(Capsule().fill(Color.red.opacity(0.85)))
                    } else {
                        Cross()
                            .stroke(Color.white, style: StrokeStyle(lineWidth: 1.4, lineCap: .round))
                            .frame(width: 9, height: 9)
                            .frame(width: 28, height: 24)
                            .background(Capsule().fill(Color.white.opacity(0.14)))
                    }
                }
                .contentShape(Rectangle().inset(by: -4))
            }
            .buttonStyle(.plain)
            .accessibilityLabel(confirming ? annotation.confirm : annotation.discard)
        }
        .padding(.horizontal, 8)
        .frame(height: 30)
    }
}

/// Paused: two bars.
struct PauseMark: Shape {
    func path(in rect: CGRect) -> Path {
        let bar = rect.width * 0.34
        var path = Path()
        path.addRoundedRect(in: CGRect(x: rect.minX, y: rect.minY, width: bar, height: rect.height), cornerSize: CGSize(width: 1, height: 1))
        path.addRoundedRect(in: CGRect(x: rect.maxX - bar, y: rect.minY, width: bar, height: rect.height), cornerSize: CGSize(width: 1, height: 1))
        return path
    }
}

/// The pen: a slanted nib.
struct PenMark: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: rect.minX + rect.width * 0.12, y: rect.maxY - rect.height * 0.12))
        path.addLine(to: CGPoint(x: rect.minX + rect.width * 0.18, y: rect.maxY - rect.height * 0.38))
        path.addLine(to: CGPoint(x: rect.maxX - rect.width * 0.28, y: rect.minY + rect.height * 0.08))
        path.addLine(to: CGPoint(x: rect.maxX - rect.width * 0.08, y: rect.minY + rect.height * 0.28))
        path.addLine(to: CGPoint(x: rect.minX + rect.width * 0.38, y: rect.maxY - rect.height * 0.18))
        path.closeSubpath()
        return path
    }
}

/// ✕.
struct Cross: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: rect.minX, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
        path.move(to: CGPoint(x: rect.maxX, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
        return path
    }
}

/// The arrow beside a person's name.
struct Chevron: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: rect.minX, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.midY))
        path.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
        return path
    }
}

/// A row of the open island: the whole width clicks, and lights up under the pointer.
struct NotchRow<Label: View>: View {
    let action: () -> Void
    @ViewBuilder let label: Label
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            label
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 8)
                .padding(.vertical, 5)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .background(RoundedRectangle(cornerRadius: 8).fill(Color.white.opacity(hovering ? 0.1 : 0)))
        .onHover { hovering = $0 }
    }
}

extension AnyTransition {
    /// Fades in growing from the top, as the app's popups do (GUI.md: scale 0.96).
    static var appear: AnyTransition {
        .opacity.combined(with: .scale(scale: 0.96, anchor: .top))
    }
}

/// Takes files and links dragged onto the island (ADR 053); the controller
/// reads them from the drag pasteboard when they are dropped.
struct IslandDrop: DropDelegate {
    static let types: [UTType] = [.fileURL, .url]

    /// The view says where they would go.
    let takes: Bool
    let act: (NotchAction) -> Void

    func validateDrop(info: DropInfo) -> Bool { takes && info.hasItemsConforming(to: Self.types) }
    func dropEntered(info: DropInfo) { act(.dragOver(true)) }
    func dropExited(info: DropInfo) { act(.dragOver(false)) }
    func dropUpdated(info: DropInfo) -> DropProposal? { DropProposal(operation: .copy) }

    func performDrop(info: DropInfo) -> Bool {
        act(.drop)
        return true
    }
}

/// A file dragged toward the island, or what a drop or ⌘V did: the drop zone
/// alone below the notch's band; also measured to size it.
struct DropContent: View {
    let context: NotchContext?
    let status: NotchDropZone.Status
    let targeted: Bool

    var body: some View {
        Group {
            if let context { DropZone(context: context, status: status, targeted: targeted, height: 64) }
        }
        .padding(.horizontal, 10)
        .padding(.top, 4)
        .padding(.bottom, 10)
    }
}

/// Where files go to the call's conversation (ADR 053): dashed and quiet at
/// rest, « Déposez des fichiers ou ⌘V »; lit while a file is over it; then
/// « Ajout… » and what main said. One line, so its height never changes.
struct DropZone: View {
    let context: NotchContext
    let status: NotchDropZone.Status
    let targeted: Bool
    let height: CGFloat

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
        HStack(spacing: 7) {
            mark
            Text(text)
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(targeted || isSaid ? Color.white : secondary)
                .lineLimit(1)
                .truncationMode(.tail)
        }
        .padding(.horizontal, 10)
        .frame(maxWidth: .infinity)
        .frame(height: height)
        .background(shape.fill(Color.white.opacity(targeted ? 0.14 : 0.04)))
        .overlay(shape.strokeBorder(
            Color.white.opacity(targeted ? 0.6 : 0.22),
            style: StrokeStyle(lineWidth: 1, dash: targeted ? [] : [4, 3])
        ))
        .animation(.easeOut(duration: 0.15), value: targeted)
        .padding(.horizontal, 8)
        .accessibilityElement(children: .combine)
    }

    private var isSaid: Bool {
        if case .said = status { true } else { false }
    }

    private var text: String {
        switch status {
        case let .said(flash): flash.text
        case .adding: context.adding
        case .idle: targeted ? context.release : context.hint
        }
    }

    @ViewBuilder
    private var mark: some View {
        switch status {
        case let .said(flash):
            if flash.ok { Checkmark().stroke(Color.green, style: StrokeStyle(lineWidth: 1.6, lineCap: .round, lineJoin: .round)).frame(width: 11, height: 9) }
        case .adding:
            ProgressView().controlSize(.mini).environment(\.colorScheme, .dark)
        case .idle:
            DropArrow().stroke(targeted ? Color.white : secondary, style: StrokeStyle(lineWidth: 1.4, lineCap: .round, lineJoin: .round))
                .frame(width: 11, height: 12)
        }
    }
}

/// An arrow down into a tray: what the zone takes.
struct DropArrow: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: rect.midX, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.midX, y: rect.maxY * 0.62))
        path.move(to: CGPoint(x: rect.midX - rect.width * 0.28, y: rect.maxY * 0.38))
        path.addLine(to: CGPoint(x: rect.midX, y: rect.maxY * 0.62))
        path.addLine(to: CGPoint(x: rect.midX + rect.width * 0.28, y: rect.maxY * 0.38))
        path.move(to: CGPoint(x: rect.minX, y: rect.maxY * 0.72))
        path.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY * 0.72))
        return path
    }
}

/// Added.
struct Checkmark: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: rect.minX, y: rect.midY))
        path.addLine(to: CGPoint(x: rect.minX + rect.width * 0.36, y: rect.maxY))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.minY))
        return path
    }
}
