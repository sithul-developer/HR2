/**
 * Code.gs  -  Web app entry point.
 *
 * doGet() renders Index.html, which pulls Styles.html and JavaScript.html
 * through include(). Every other server-side routine lives in a domain
 * module: Config, Database, Auth, Utils, Dashboard, Staff, Education,
 * Career, Training, Performance, Settings, Reports, Recruitment, Users,
 * Media, Maintenance and Setup (see README.md).
 */

function doGet(e) {
  return HtmlService.createTemplateFromFile('Index').evaluate()
    .setTitle('HR Staff Profile Management')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}
function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}
