module.exports = {
  root: true,
  extends: ['universe/native'],
  rules: {
    'react-hooks/exhaustive-deps': 'warn',
    'no-console': ['warn', { allow: ['warn', 'error'] }],
  },
  overrides: [
    {
      // Node-side tooling (Metro/Babel/Jest config, build scripts)
      files: ['*.js', 'scripts/**/*.js', '__mocks__/**/*.js'],
      env: { node: true },
      rules: {
        // console is the CLI's output channel here; these files never ship
        // in the app bundle.
        'no-console': 'off',
      },
    },
    {
      // The logging facade is the one place allowed to call console — its
      // level gating is what C6 relies on in release builds.
      files: ['src/utils/logger.ts'],
      rules: {
        'no-console': 'off',
      },
    },
    {
      files: ['tests/**/*.ts', '**/*.test.ts', '**/*.test.tsx'],
      env: { jest: true },
      rules: {
        'no-console': 'off',
      },
    },
  ],
};
