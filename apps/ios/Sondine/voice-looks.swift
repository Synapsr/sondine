import SondinePhone
import SwiftUI
import UIKit

// How a voice shows, as on the Mac (985082d, ADR 050): a round avatar, the
// person's photo or their initial on their highlighter, and their name. The
// Mac says each voice's number, colour and photo key (sync version 3); the
// photos come by key and stay in the app's memory only, gone when it leaves
// the front. From an older Mac a voice has its number and no colour.

extension Theme {
    /// One highlighter per voice (tokens.css `--voice-1` to `--voice-6`): soft in light, deep in dark.
    static func voice(_ tint: Int) -> Color {
        switch tint {
        case 1: Color(light: 0xFDEAA0, dark: 0x5A4A14)
        case 2: Color(light: 0xC9F0D6, dark: 0x1E4A33)
        case 3: Color(light: 0xCFE3FB, dark: 0x1F3B5C)
        case 4: Color(light: 0xF9D3E6, dark: 0x5A2340)
        case 5: Color(light: 0xE0D9FB, dark: 0x3A2F60)
        default: Color(light: 0xFDDCBF, dark: 0x5A3518)
        }
    }
}

/// A voice as a screen shows it: its words, its initial, its colour, its photo's key.
struct VoiceLook: Equatable, Identifiable {
    let name: String
    /// Nil: « ? », a voice nobody is known as.
    let initial: String?
    /// Nil: neutral, as the user's own voice.
    let tint: Int?
    let photo: String?
    /// One avatar per person in a group: the same name is the same person.
    var id: String { name }

    init(_ speaker: PhoneSpeaker?) {
        name = VoiceWords.speaker(speaker)
        let person = speaker.flatMap { $0.isSelf ? nil : ($0.name ?? $0.guess) }
        initial = speaker?.isSelf == true ? name.first.map(String.init) : person?.first.map { String($0).uppercased() }
        tint = speaker?.tint ?? nil
        photo = speaker?.photo ?? nil
    }

    /// The voices of a transcript, one per person, the user first, as the Mac's header groups them.
    static func group(_ speakers: [PhoneSpeaker]) -> [VoiceLook] {
        var seen = Set<String>()
        return speakers
            .sorted { ($0.isSelf ? 0 : 1, $0.ordinal) < ($1.isSelf ? 0 : 1, $1.ordinal) }
            .map(VoiceLook.init)
            .filter { seen.insert($0.id).inserted }
    }
}

/// The photos the Mac gave, by key, for this stay in front of the app only.
@MainActor @Observable
final class PhotoCache {
    private var images: [String: UIImage] = [:]
    private var asked: Set<String> = []
    private var session = -1

    func image(_ key: String) -> UIImage? { images[key] }

    /// Asks the Mac once per stay in front; a photo it cannot give leaves the initial.
    func load(_ key: String, model: AppModel) async {
        if session != model.memorySession {
            images = [:]
            asked = []
            session = model.memorySession
        }
        guard model.isActive, asked.insert(key).inserted else { return }
        let asking = session
        guard let bytes = await model.memory.photo(key), let image = UIImage(data: bytes) else { return }
        if asking == session { images[key] = image }
    }
}

/// A round avatar: the photo, or the initial on the voice's colour (« ? » when nobody is known).
struct VoiceAvatar: View {
    @Environment(AppModel.self) private var model
    let look: VoiceLook
    var size: CGFloat = 24

    var body: some View {
        ZStack {
            Circle().fill(look.tint.map(Theme.voice) ?? Theme.surface)
            if let key = look.photo, let image = model.photos.image(key) {
                Image(uiImage: image).resizable().scaledToFill()
            } else {
                Text(look.initial ?? "?")
                    .font(Theme.allo(size * 0.46, .medium, relativeTo: .caption))
                    .foregroundStyle(Theme.text)
            }
        }
        .frame(width: size, height: size)
        .clipShape(.circle)
        .accessibilityHidden(true)
        .task(id: look.photo) {
            if let key = look.photo { await model.photos.load(key, model: model) }
        }
    }
}

/// The people of a conversation under its title, as the Mac's grouped avatars:
/// four side by side, then « +2 », and their names.
struct VoiceGroup: View {
    let looks: [VoiceLook]
    private static let shown = 4

    var body: some View {
        if !looks.isEmpty {
            HStack(spacing: Theme.Space.xs) {
                HStack(spacing: -6) {
                    ForEach(looks.prefix(Self.shown)) { look in
                        VoiceAvatar(look: look, size: 26)
                            .overlay(Circle().strokeBorder(Theme.canvas, lineWidth: 2))
                    }
                    if looks.count > Self.shown {
                        Text(verbatim: "+\(looks.count - Self.shown)")
                            .font(Theme.Text.xs.monospacedDigit())
                            .foregroundStyle(Theme.muted)
                            .frame(width: 26, height: 26)
                            .background(Theme.surface, in: .circle)
                            .overlay(Circle().strokeBorder(Theme.canvas, lineWidth: 2))
                    }
                }
                Text(ListFormatter.localizedString(byJoining: looks.map(\.name)))
                    .font(Theme.Text.s)
                    .foregroundStyle(Theme.muted)
                    .lineLimit(1)
            }
            .accessibilityElement(children: .combine)
        }
    }
}

/// A row's tile: the site's mark the Mac shows (YouTube, Vimeo, Twitch, in
/// their colours, ADR 009), else the kind's symbol.
struct EpisodeTile: View {
    let episode: PhoneEpisode
    var size: CGFloat = 32

    var body: some View {
        if let site = episode.mark {
            Image(MemoryWords.markImage(site))
                .resizable()
                .scaledToFit()
                .frame(width: size, height: size)
                .accessibilityHidden(true)
        } else {
            KindTile(symbol: MemoryWords.symbol(episode), size: size)
        }
    }
}
