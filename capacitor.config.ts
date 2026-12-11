import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.dreamline.ai',
  appName: 'DreamLineAI',
  webDir: 'dist',
  android: {
    allowMixedContent: false,
    useLegacyBridge: true
  },
  ios: {
    allowsLinkPreview: false
  }
};

export default config;
