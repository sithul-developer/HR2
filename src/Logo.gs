/**
 * Logo.gs  -  BVM Petroleum identity, shared by the web app and the documents.
 *
 *  - LOGO_GOLD / LOGO_TEAL are the only place the brand colours are written
 *    down, so the screen and the exported Excel / PDF files cannot drift apart.
 *  - logoMarkSvg_() and logoLockupSvg_() return inline SVG. Index.html prints
 *    them with a force-printing scriptlet (a raw-output tag), so the browser
 *    always gets a crisp vector mark at any size and no extra HTTP request is
 *    needed (Apps Script can only serve HTML, not image files).
 *  - Google's HTML to PDF converter drops inline SVG, so the documents use the
 *    pre-rasterised LOGO_DROP_PNG_B64 droplet through logoDropPngUri_(). It is
 *    the same artwork, rendered once from the paths below (240x330 px, gold
 *    #F2A73B, transparent background).
 *
 * Keep the droplet geometry in step with the PNG when the shape changes.
 */

const LOGO_GOLD = '#F2A73B';
const LOGO_TEAL = '#009C94';
const LOGO_FONT = 'Roboto, Segoe UI, Helvetica Neue, Arial, sans-serif';

/**
 * Two nested, stroke-only droplets in a 64 x 88 box (the mark of the logo).
 * @param {number=} outerWidth Outer stroke width.
 * @param {number=} innerWidth Inner stroke width.
 * @return {string} SVG path markup.
 */
function logoDropPaths_(outerWidth, innerWidth) {
  const stroke = function (w) {
    return 'fill="none" stroke="' + LOGO_GOLD + '" stroke-width="' + w + '"' +
      ' stroke-linejoin="round" stroke-linecap="round"';
  };
  return '<path d="M32 6C32 6 7 31 7 55c0 17 11.5 29 25 29s25-12 25-29C57 31 32 6 32 6Z" ' +
      stroke(Number(outerWidth) > 0 ? Number(outerWidth) : 6) + '/>' +
    '<path d="M32 35C32 35 20 48 20 61c0 9 5 16 12 16s12-7 12-16c0-13-12-26-12-26Z" ' +
      stroke(Number(innerWidth) > 0 ? Number(innerWidth) : 5.5) + '/>';
}

/**
 * Droplet mark on its own (sidebar chips, PDF header, e-mail style blocks).
 * @param {number=} height Rendered height in px.
 * @param {string=} cls Extra CSS class.
 * @return {string} SVG markup.
 */
function logoMarkSvg_(height, cls) {
  const h = Number(height) > 0 ? Number(height) : 32;
  const w = Math.round(h * 64 / 88 * 100) / 100;
  return '<svg class="' + (cls || 'bvm-mark') + '" width="' + w + '" height="' + h +
    '" viewBox="0 0 64 88" role="img" aria-label="BVM Petroleum"' +
    ' xmlns="http://www.w3.org/2000/svg">' + logoDropPaths_() + '</svg>';
}

/**
 * Full lockup: droplet plus the "bvmpetroleum" wordmark.
 * @param {{width: (number|undefined), layout: (string|undefined), cls: (string|undefined)}=} opts
 *   width  target width in px (default 190), layout 'row' (default) or 'stack',
 *   cls    CSS class for the svg element.
 * @return {string} SVG markup.
 */
function logoLockupSvg_(opts) {
  const o = opts || {};
  const width = Number(o.width) > 0 ? Number(o.width) : 190;
  const stacked = o.layout === 'stack';
  const vbW = 330;
  const vbH = stacked ? 160 : 96;
  const height = Math.round(width * vbH / vbW * 100) / 100;
  // textLength pins the wordmark width so a missing font can never push the
  // last letter outside the view box.
  const text = '<text ' + (stacked ? 'x="165" y="140" text-anchor="middle"' : 'x="76" y="66"') +
    ' font-family="' + LOGO_FONT + '" font-size="34" font-weight="700" fill="' + LOGO_TEAL +
    '" letter-spacing="-0.8" textLength="214" lengthAdjust="spacingAndGlyphs">bvmpetroleum</text>';
  const mark = '<g transform="translate(' + (stacked ? '133' : '0') + ',4)">' +
    logoDropPaths_() + '</g>';
  return '<svg class="' + (o.cls || 'bvm-lockup') + '" width="' + width + '" height="' + height +
    '" viewBox="0 0 ' + vbW + ' ' + vbH + '" role="img" aria-label="BVM Petroleum"' +
    ' xmlns="http://www.w3.org/2000/svg">' + mark + text + '</svg>';
}

/**
 * @return {string} PNG data URI of the droplet, for documents (PDF) and the
 *   browser tab icon.
 */
function logoDropPngUri_() {
  return 'data:image/png;base64,' + LOGO_DROP_PNG_B64;
}

/**
 * @return {string} Vector data URI (tiny, used for the favicon).
 */
function logoMarkDataUri_() {
  return 'data:image/svg+xml,' + encodeURIComponent(logoMarkSvg_(88));
}

/**
 * The droplet, rasterised to a 240 x 330 PNG (8-bit RGBA, transparent
 * background) so the PDF converter - which ignores inline SVG - can print it.
 * Generated from logoDropPaths_(); regenerate only if the shape changes.
 */
const LOGO_DROP_PNG_B64 = [
  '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',
].join('');
