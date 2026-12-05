/**
 * Utils.gs  -  Small date/string helpers shared across modules.
 */

/**
 * Formats a date as yyyy-MM-dd without calling Utilities.formatDate().
 *
 * `mapStaffRow_` used to call this six times per row, and every
 * Utilities.formatDate() is a service call - 300K of them for a 50K-row list.
 * The V8 runtime evaluates Date getters in the script time zone (the manifest
 * timeZone), which is the same zone the old call passed explicitly, so the
 * output is unchanged.
 *
 * @param {*} v Date, date string or blank.
 * @return {string} yyyy-MM-dd or ''.
 */
function fastDateStr_(v) {
  if (!v) return '';
  if (v instanceof Date) {
    if (isNaN(v.getTime())) return '';
    const year = v.getFullYear();
    const month = String(v.getMonth() + 1).padStart(2, '0');
    const day = String(v.getDate()).padStart(2, '0');
    return year + '-' + month + '-' + day;
  }
  return String(v).slice(0, 10);
}

/**
 * @param {*} v Date or date string.
 * @return {string} yyyy-MM-dd or ''.
 */
function dateStr_(v) {
  return fastDateStr_(v);
}

/**
 * Length of service as "3y 4m", computed from the yyyy-MM-dd components so it
 * never constructs a Date from a string (which is UTC-parsed and can shift a
 * day for users east of Greenwich).
 *
 * @param {*} hireDate Hire date.
 * @return {string} "Ny Nm" or ''.
 */
function fastLengthOfService_(hireDate) {
  const text = fastDateStr_(hireDate);
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (!match) return '';
  const now = new Date();
  let years = now.getFullYear() - Number(match[1]);
  let months = now.getMonth() - (Number(match[2]) - 1);
  if (months < 0) { years--; months += 12; }
  if (now.getDate() < Number(match[3])) months--;
  if (months < 0) { months += 12; }
  if (years < 0) return '';
  return years + 'y ' + months + 'm';
}

/**
 * @param {*} hireDate Hire date.
 * @return {string} "Ny Nm" or ''.
 */
function computeLOS_(hireDate) {
  return fastLengthOfService_(hireDate);
}
