// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "HecateUI",
    platforms: [.macOS(.v15), .iOS(.v18)],
    products: [.library(name: "HecateUI", targets: ["HecateUI"])],
    dependencies: [.package(url: "https://github.com/nickjmorrow/shared-ui", from: "0.13.0")],
    targets: [
        .target(name: "HecateUI", dependencies: [.product(name: "SharedUI", package: "shared-ui")], resources: [.copy("Resources/Fonts")], swiftSettings: [.swiftLanguageMode(.v5)]),
        .testTarget(name: "HecateUITests", dependencies: ["HecateUI"], swiftSettings: [.swiftLanguageMode(.v5)]),
    ]
)
