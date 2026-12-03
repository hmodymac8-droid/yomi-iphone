import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'app.yomi.reader',
  appName: 'Yomi',
  webDir: 'dist-phone',
  backgroundColor: '#111111',
  ios: {
    contentInset: 'never',
    scrollEnabled: true,
    limitsNavigationsToAppBoundDomains: false,
    backgroundColor: '#111111'
  },
  plugins: {
    // The phone code calls CapacitorHttp.request directly; fetch/XHR stay untouched.
    CapacitorHttp: { enabled: false }
  }
}

export default config
