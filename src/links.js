// SPDX-License-Identifier: MIT
//
// Every address the page links to, in one place. index.html itself contains no outside address.
// The links are ordinary links that open in a new tab when a person clicks them: the page never
// loads anything from them. releaseApi is the one address the page itself asks (src/hosted.js):
// GitHub's list of a release's files with their checksums, to check a downloaded release image.

export const LINKS = Object.freeze({
  firmware: 'https://github.com/columna1/open-ms2130',
  releases: 'https://github.com/columna1/open-ms2130/releases',
  releaseApi: 'https://api.github.com/repos/columna1/open-ms2130/releases',
  // PROJECT LINK: the repository of this page. Not set yet: the footer says so while this is null.
  project: 'https://github.com/nirbhayagga/open-ms2130-webflash',
});
