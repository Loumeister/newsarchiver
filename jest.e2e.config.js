// End-to-end tests drive a real Chromium with the unpacked extension: `npm run test:e2e`.
module.exports = {
  testMatch: ['<rootDir>/tests/e2e/**/*.e2e.js'],
  testTimeout: 120000,
};
