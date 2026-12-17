import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildWeather, iconFor, freshObservation } from '../weather-map.js';

function fx(name) { return JSON.parse(readFileSync(new URL('./fixtures/bom-' + name + '.json', import.meta.url))); }

var NOW = new Date('2026-12-17T22:05:00Z'); // 9:05 AM on 18 Dec in Sydney (AEDT), just after the observation

var input = function () {
  return {
    hourly: fx('1hourly'), threeHourly: fx('3hourly'), daily: fx('daily'), astro: fx('astro'),
    texts: fx('texts'), observations: fx('observations'),
    timezone: 'Australia/Sydney', now: NOW
  };
};

function hour(time) {
  return fx('1hourly').fcst.reduce(function (a, d) { return a.concat(d['1hourly']); }, []).filter(function (h) { return h.time_utc === time; })[0];
}
function block(time) {
  return fx('3hourly').fcst.reduce(function (a, d) { return a.concat(d['3hourly']); }, [])
    .filter(function (b) { return b.start_time_utc <= time && b.end_time_utc > time; })[0].atm.surf_air;
}

test('iconFor maps BOM icon codes to the dashboard icon set', function () {
  assert.equal(iconFor(1, false), 'sun');
  assert.equal(iconFor(1, true), 'moon');
  assert.equal(iconFor(2, true), 'moon');
  assert.equal(iconFor(3, false), 'partly');
  assert.equal(iconFor(3, true), 'moon');
  assert.equal(iconFor(4, false), 'cloud');
  assert.equal(iconFor(10, true), 'cloud');
  assert.equal(iconFor(8, false), 'rain');
  assert.equal(iconFor(11, false), 'rain');
  assert.equal(iconFor(12, true), 'rain');
  assert.equal(iconFor(16, false), 'rain');
  assert.equal(iconFor(17, false), 'rain');
  assert.equal(iconFor(99, false), 'cloud');
  assert.equal(iconFor(undefined, false), 'cloud');
});

test('buildWeather returns the DATA.weather shape: 24 hour-of-day slots', function () {
  var w = buildWeather(input());
  ['t', 'c', 'p'].forEach(function (k) {
    assert.equal(w[k].length, 24, k);
    w[k].forEach(function (v, i) { assert.notEqual(v, undefined, k + '[' + i + ']'); assert.notEqual(v, null, k + '[' + i + ']'); });
  });
  w.t.forEach(function (v) { assert.ok(Number.isInteger(v)); });
  w.p.forEach(function (v) { assert.ok(Number.isInteger(v) && v >= 0 && v <= 100); });
  var icons = ['sun', 'moon', 'partly', 'cloud', 'rain'];
  w.c.forEach(function (v) { assert.ok(icons.indexOf(v) > -1, v); });
});

test('slot for the current local hour uses the live observation', function () {
  var w = buildWeather(input());
  assert.equal(w.t[9], Math.round(fx('observations').obs.temp.dry_bulb_1min_cel)); // 20.8 -> 21
});

test('temperature comes from the hour, icon and rain chance from its 3-hour block', function () {
  var w = buildWeather(input());
  // 10 AM local is 23:00Z, in the 21:00-00:00Z block
  assert.equal(w.t[10], Math.round(hour('2026-12-17T23:00:00Z').atm.surf_air.temp_cel));
  assert.equal(w.p[10], Math.round(block('2026-12-17T23:00:00Z').precip.precip_any_probability_percent));
  assert.equal(w.c[10], iconFor(block('2026-12-17T23:00:00Z').weather.icon_code, false));
  // 8 PM local (09:00Z) is a showery block
  assert.equal(w.c[20], 'rain');
  assert.equal(w.p[20], Math.round(block('2026-12-18T09:00:00Z').precip.precip_any_probability_percent));
});

test('hours already past today are the next day’s occurrence', function () {
  var w = buildWeather(input());
  // 8 AM local has passed, so it is 19 Dec 8 AM (2026-12-18T21:00:00Z)
  assert.equal(w.t[8], Math.round(hour('2026-12-18T21:00:00Z').atm.surf_air.temp_cel));
});

test('clear and partly cloudy hours after sunset get the moon', function () {
  var inp = input(), w;
  // Force every block to "partly cloudy": hours after the 8:04 PM sunset are night, 8 PM itself is still day.
  inp.threeHourly.fcst.forEach(function (d) { d['3hourly'].forEach(function (b) { b.atm.surf_air.weather.icon_code = 3; }); });
  w = buildWeather(inp);
  assert.equal(w.c[20], 'partly');
  assert.equal(w.c[21], 'moon');
  assert.equal(w.c[3], 'moon');
  assert.equal(w.c[12], 'partly');
});

test('without sunrise and sunset, night is 8 PM to 6 AM', function () {
  var inp = input(); inp.astro = null;
  inp.threeHourly.fcst.forEach(function (d) { d['3hourly'].forEach(function (b) { b.atm.surf_air.weather.icon_code = 1; }); });
  var w = buildWeather(inp);
  assert.equal(w.c[19], 'sun');
  assert.equal(w.c[20], 'moon');
  assert.equal(w.c[5], 'moon');
  assert.equal(w.c[6], 'sun');
});

test('summary fields come from the observation and the daily forecast', function () {
  var w = buildWeather(input()), o = fx('observations').obs;
  assert.equal(w.feels, Math.round(o.temp.apparent_1min_cel));
  assert.equal(w.humidity, Math.round(o.temp.rel_hum_percent));
  assert.equal(w.wind, Math.round(o.wind.speed_10m_mps * 3.6)); // m/s -> km/h
  var today = fx('daily').fcst.daily[0].atm.surf_air;              // 18 Dec starts at 13:00Z on the 17th
  assert.equal(w.hi, Math.round(today.temp_max_cel));
  assert.equal(w.lo, Math.round(today.temp_min_cel));
});

test('a stale or missing observation is ignored', function () {
  var o = fx('observations');
  assert.equal(freshObservation(o, new Date('2026-12-18T02:00:00Z')), null); // 4 hours old
  assert.ok(freshObservation(o, NOW));
  assert.equal(freshObservation(null, NOW), null);
  var inp = input(); inp.observations = null;
  var w = buildWeather(inp);
  assert.equal(w.t[9], Math.round(hour('2026-12-17T22:00:00Z').atm.surf_air.temp_cel));
  assert.equal(w.feels, w.t[9]);
  assert.equal(w.humidity, null);
  assert.equal(w.wind, null);
});

test('hi/lo fall back to the observed extremes, then to the hourly extremes', function () {
  var inp = input(); inp.daily = null;
  var w = buildWeather(inp), o = fx('observations').obs;
  assert.equal(w.hi, Math.round(o.temp.dry_bulb_max_cel));
  assert.equal(w.lo, Math.round(o.temp.dry_bulb_min_cel));
  inp.observations = null;
  w = buildWeather(inp);
  assert.equal(w.hi, Math.max.apply(null, w.t));
  assert.equal(w.lo, Math.min.apply(null, w.t));
});

test('fewer than 24 hours of forecast is an error, not a half-filled array', function () {
  var inp = input(); inp.hourly.fcst = [{ '1hourly': inp.hourly.fcst[0]['1hourly'].slice(0, 5) }];
  assert.throws(function () { buildWeather(inp); }, /hourly/);
  inp = input(); inp.threeHourly = null;
  assert.throws(function () { buildWeather(inp); }, /hourly/);
});

test("text is BOM's précis for today, or null without forecast texts", function () {
  assert.equal(buildWeather(input()).text, 'Late shower or two.'); // the entry dated 13:00Z on the 17th is 18 Dec locally
  var inp = input(); inp.texts = null;
  assert.equal(buildWeather(inp).text, null);
});

test('days lists each forecast day by local date, skipping entries without a forecast', function () {
  var w = buildWeather(input()), daily = fx('daily').fcst.daily;
  var usable = daily.filter(function (d) { return d.atm.surf_air.weather && d.atm.surf_air.weather.icon_code; });
  assert.ok(usable.length < daily.length); // BOM's last day has only a minimum
  assert.equal(w.days.length, usable.length);
  assert.equal(w.days[0].day, '2026-12-18'); // 13:00Z the day before is already the 18th in Sydney
  assert.equal(w.days[1].day, '2026-12-19');
  var a = usable[1].atm.surf_air;
  assert.equal(w.days[1].hi, Math.round(a.temp_max_cel));
  assert.equal(w.days[1].lo, Math.round(a.temp_min_cel));
  assert.equal(w.days[1].p, Math.round(a.precip.any_probability_percent));
  assert.equal(w.days[1].c, iconFor(a.weather.icon_code, false));
});

test('days is empty without a daily forecast', function () {
  var inp = input(); inp.daily = null;
  assert.deepEqual(buildWeather(inp).days, []);
});
