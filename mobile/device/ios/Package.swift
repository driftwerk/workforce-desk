// swift-tools-version:5.7
import PackageDescription

let package = Package(
  name: "tauri-plugin-desk-device",
  platforms: [.iOS(.v16)],
  products: [
    .library(name: "tauri-plugin-desk-device", type: .static, targets: ["tauri-plugin-desk-device"])
  ],
  dependencies: [.package(name: "Tauri", path: "../.tauri/tauri-api")],
  targets: [
    .target(
      name: "tauri-plugin-desk-device", dependencies: [.byName(name: "Tauri")], path: "Sources")
  ]
)
