// Gated via api.env() rather than process.env.NODE_ENV: the RN Gradle bundle
// task never sets NODE_ENV, but @react-native/metro-babel-transformer sets
// BABEL_ENV='production' for `--dev false` builds (and 'development' otherwise),
// so this is what actually distinguishes release from debug bundles.
module.exports = (api) => {
  const isProduction = api.env('production');

  const plugins = [
    // Loads .env / .env.local / .env.<mode> and inlines `process.env.<KEY>`
    // at build time (this is what Expo used to do for EXPO_PUBLIC_* vars).
    ['module:react-native-dotenv', { path: '.env', moduleName: '@env' }],
    // React Native 0.73's Metro preset only ships the class-properties
    // transform; newer deps (e.g. @tanstack/query-core v5.10x) use class
    // private *methods* (#foo()), which need their own transform.
    ['@babel/plugin-transform-private-methods', { loose: true }],
    ['@babel/plugin-transform-private-property-in-object', { loose: true }],
    [
      'babel-plugin-module-resolver',
      {
        root: ['./src'],
        extensions: ['.ts', '.tsx', '.js', '.jsx', '.json'],
      },
    ],
  ];

  if (isProduction) {
    // Strip console.* from release bundles (C6): React Native does not do
    // this itself, so raw logs are readable via adb logcat / the Xcode
    // console. Keep warn/error so real failures still surface.
    plugins.push(['transform-remove-console', { exclude: ['error', 'warn'] }]);
  }

  // Reanimated's plugin must stay last.
  plugins.push('react-native-reanimated/plugin');

  return {
    presets: ['module:metro-react-native-babel-preset'],
    plugins,
  };
};
