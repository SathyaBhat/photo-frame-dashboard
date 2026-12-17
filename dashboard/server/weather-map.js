// Maps Bureau of Meteorology API (api.bom.gov.au/apikey/v1) responses to the dashboard's DATA.weather shape:
// t/c/p are 24 slots indexed by local hour of day, each holding the next occurrence of that hour.
// Temperatures come from the 1-hourly forecast; icon and rain chance from the 3-hourly block that contains the hour.

// BOM forecast icon codes (1 sunny, 2 clear, 3 partly cloudy, 4 cloudy, 6 haze, 8 light shower, 9 windy, 10 fog,
// 11 shower, 12 rain, 13 dust, 14 frost, 15 snow, 16 storm, 17 light shower).
var CLEAR = { 1: 1, 2: 1 };
var PARTLY = { 3: 1 };
var RAIN = { 8: 1, 11: 1, 12: 1, 16: 1, 17: 1 };
var OBS_MAX_AGE = 3 * 3600e3; // a station that stopped reporting should not set "now"

export function iconFor(code, isNight) {
  if (RAIN[code]) return 'rain';
  if (CLEAR[code]) return isNight ? 'moon' : 'sun';
  if (PARTLY[code]) return isNight ? 'moon' : 'partly';
  return 'cloud';
}

function localParts(date, timeZone) {
  var p = {};
  new Intl.DateTimeFormat('en-CA', { timeZone: timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
    .formatToParts(date).forEach(function (x) { p[x.type] = x.value; });
  return { day: p.year + '-' + p.month + '-' + p.day, hour: +p.hour };
}

function num(v) { return typeof v === 'number' ? Math.round(v) : null; }
function air(x) { return (x && x.atm && x.atm.surf_air) || {}; }
// Forecast payloads group rows by day: { fcst: [{ '1hourly': [...] }, ...] }.
function rows(payload, key) {
  var days = payload && Array.isArray(payload.fcst) ? payload.fcst : [];
  return days.reduce(function (out, d) { return out.concat(Array.isArray(d[key]) ? d[key] : []); }, []);
}
function dailyRows(payload) { return payload && payload.fcst && Array.isArray(payload.fcst.daily) ? payload.fcst.daily : []; }

// Sunrise and sunset per local date, from /forecasts/astro. Without them, night is 8 PM to 6 AM.
function nightTest(astro, tz) {
  var sun = {};
  dailyRows(astro).forEach(function (d) {
    var a = d.astro || {};
    if (d.date_utc && a.sunrise_utc && a.sunset_utc) sun[localParts(new Date(d.date_utc), tz).day] = [+new Date(a.sunrise_utc), +new Date(a.sunset_utc)];
  });
  return function (at) {
    var s = sun[localParts(at, tz).day];
    if (s) return +at < s[0] || +at >= s[1];
    var h = localParts(at, tz).hour;
    return h < 6 || h >= 20;
  };
}

// The observation's values, or null when it is missing or too old to describe "now".
export function freshObservation(payload, now) {
  var o = payload && payload.obs;
  if (!o || !o.datetime_utc || !o.temp || typeof o.temp.dry_bulb_1min_cel !== 'number') return null;
  if (+now - +new Date(o.datetime_utc) > OBS_MAX_AGE) return null;
  return o;
}

export function buildWeather(input) {
  var tz = input.timezone, now = input.now, obs = freshObservation(input.observations, now);
  var t = new Array(24), c = new Array(24), p = new Array(24), filled = 0;
  var nowHour = localParts(now, tz).hour, isNight = nightTest(input.astro, tz);
  var blocks = rows(input.threeHourly, '3hourly');

  rows(input.hourly, '1hourly').forEach(function (e) {
    var at = new Date(e.time_utc);
    if (isNaN(at) || +at + 36e5 <= +now) return; // this hour is over
    var temp = num(air(e).temp_cel);
    var block = blocks.filter(function (b) { return b.start_time_utc <= e.time_utc && b.end_time_utc > e.time_utc; })[0];
    if (temp === null || !block) return;
    var h = localParts(at, tz).hour;
    if (t[h] !== undefined) return;
    var b = air(block), chance = b.precip && b.precip.precip_any_probability_percent;
    t[h] = temp;
    c[h] = iconFor(b.weather && b.weather.icon_code, isNight(at));
    p[h] = typeof chance === 'number' ? Math.round(chance) : 0;
    filled++;
  });
  if (filled < 24) throw new Error('BOM hourly forecast covers only ' + filled + ' of 24 hours');

  if (obs) t[nowHour] = Math.round(obs.temp.dry_bulb_1min_cel);

  var today = localParts(now, tz).day;
  function isToday(d) { return d.date_utc && localParts(new Date(d.date_utc), tz).day === today; }
  var day = air(dailyRows(input.daily).filter(isToday)[0]);
  var hi = num(day.temp_max_cel), lo = num(day.temp_min_cel);
  if (hi === null && obs) hi = num(obs.temp.dry_bulb_max_cel);
  if (lo === null && obs) lo = num(obs.temp.dry_bulb_min_cel);
  if (hi === null) hi = Math.max.apply(null, t);
  if (lo === null) lo = Math.min.apply(null, t);

  // One entry per forecast day, keyed by the local date, for the dashboard's multi-day strip.
  var days = dailyRows(input.daily).filter(function (d) { return d.date_utc && air(d).weather && air(d).weather.icon_code; }).map(function (d) {
    var a = air(d), chance = a.precip && a.precip.any_probability_percent;
    return {
      day: localParts(new Date(d.date_utc), tz).day,
      hi: num(a.temp_max_cel), lo: num(a.temp_min_cel),
      p: typeof chance === 'number' ? Math.round(chance) : 0,
      c: iconFor(a.weather.icon_code, false)
    };
  });

  // BOM's one-line précis for today ("Late shower or two."), from /forecasts/texts.
  var text = air(dailyRows(input.texts).filter(isToday)[0]).weather;

  return {
    hi: hi, lo: lo,
    feels: obs && num(obs.temp.apparent_1min_cel) !== null ? num(obs.temp.apparent_1min_cel) : t[nowHour],
    humidity: obs ? num(obs.temp.rel_hum_percent) : null,
    wind: obs && obs.wind && typeof obs.wind.speed_10m_mps === 'number' ? Math.round(obs.wind.speed_10m_mps * 3.6) : null,
    text: (text && text.precis_text) || null,
    t: t, c: c, p: p, days: days
  };
}
