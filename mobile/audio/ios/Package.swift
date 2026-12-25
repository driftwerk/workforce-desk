// swift-tools-version:5.7
import PackageDescription

let package = Package(
  name: "tauri-plugin-desk-audio",
  platforms: [.iOS(.v16)],
  products: [
    .library(name: "tauri-plugin-desk-audio", type: .static, targets: ["tauri-plugin-desk-audio"])
  ],
  targets: [.target(name: "tauri-plugin-desk-audio", path: "Sources")]
)
