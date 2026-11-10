// Reuse the extension's pinned Playwright dependency from any working directory.
const path = require('node:path');

module.exports = require(process.env.PLAYWRIGHT_MODULE || require.resolve('playwright', {
  paths: [path.resolve(__dirname, '../../guangji_extension')],
}));
