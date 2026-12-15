import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.tradevault.app',
  appName: 'TradeVault',
  webDir: 'out',
  server: {
    url: 'https://tradevault-sepia.vercel.app',
    cleartext: false,
  },
};

export default config;