// swift-tools-version: 6.4
import PackageDescription

// sondine-aec (ADR 055): WebRTC's AEC3 takes the far voice of a call out of
// the microphone, after the call. A package of its own: its static library is
// built from pinned sources by ../scripts/build-webrtc-apm.sh into ../.deps,
// which the rest of native/ never needs.
let root = String(#filePath.dropLast("Package.swift".count))
let deps = root + "../.deps/webrtc-apm/"
let infoPlist = root + "Sources/sondine-aec/Info.plist"

let package = Package(
    name: "SondineAec",
    platforms: [.macOS(.v27)],
    products: [
        .executable(name: "sondine-aec", targets: ["sondine-aec"]),
    ],
    targets: [
        // A C shim over webrtc-audio-processing 2.1's AudioProcessing, AEC3 only
        // (no noise suppression, no gain control), with a 250 ms adaptive filter.
        .target(
            name: "CSondineAec",
            cxxSettings: [
                .define("WEBRTC_POSIX"),
                .define("WEBRTC_MAC"),
                .define("WEBRTC_APM_DEBUG_DUMP", to: "0"),
                .define("NDEBUG"),
                .unsafeFlags(["-std=c++17", "-I", deps + "include"]),
            ],
            linkerSettings: [
                .linkedLibrary("c++"),
                .unsafeFlags(["-L", deps + "lib", "-lwebrtc-apm"]),
                .linkedFramework("CoreFoundation"),
            ]
        ),
        // The stream on stdin and stdout, and the canceller behind it.
        .target(name: "SondineAec", dependencies: ["CSondineAec"]),
        .executableTarget(
            name: "sondine-aec",
            dependencies: ["SondineAec"],
            exclude: ["Info.plist"],
            linkerSettings: [
                .unsafeFlags(["-Xlinker", "-sectcreate", "-Xlinker", "__TEXT", "-Xlinker", "__info_plist", "-Xlinker", infoPlist]),
            ]
        ),
        .testTarget(name: "SondineAecTests", dependencies: ["SondineAec", "sondine-aec"]),
    ]
)
