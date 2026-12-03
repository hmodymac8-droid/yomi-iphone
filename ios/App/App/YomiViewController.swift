import UIKit
import WebKit
import Capacitor

/// The app's bridge view controller: adds the yomi-img picture scheme and the YomiNative plugin.
class YomiViewController: CAPBridgeViewController {
    private let imageHandler = YomiImageHandler()

    override func webViewConfiguration(for instanceConfiguration: InstanceConfiguration) -> WKWebViewConfiguration {
        let config = super.webViewConfiguration(for: instanceConfiguration)
        config.setURLSchemeHandler(imageHandler, forURLScheme: "yomi-img")
        return config
    }

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.registerPluginInstance(YomiNativePlugin())
    }
}
