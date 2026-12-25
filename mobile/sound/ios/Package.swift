// swift-tools-version:5.7
import PackageDescription

let package = Package(
  name: "tauri-plugin-desk-sound",
  platforms: [.iOS(.v16)],
  products: [
    .library(name: "tauri-plugin-desk-sound", type: .static, targets: ["tauri-plugin-desk-sound"])
  ],
  dependencies: [.package(name: "Tauri", path: "../.tauri/tauri-api")],
  targets: [
    .target(
      name: "tauri-plugin-desk-sound", dependencies: [.byName(name: "Tauri")], path: "Sources")
  ]
)
