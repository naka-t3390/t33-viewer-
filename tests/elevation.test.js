import { test } from "node:test";
import assert from "node:assert/strict";
import { altitudeM, buildElevationProfile, elevationAt, timeAtKm } from "../js/elevation.js";
import { areaPath } from "../js/elevation-chart.js";
import { createCanSignalParser } from "../js/can-signals.js";
import { parseKmlTrack } from "../js/parse.js";

// 60km/h で 2 分 = 2km。標高は 100m から 1 秒 1m ずつ上がる。
const speed = Array.from({ length: 121 }, (_, t) => ({ t, kmh: 60 }));
const altitude = Array.from({ length: 121 }, (_, t) => ({ t, m: 100 + t }));
const near = (a, b, e = 0.01) => assert.ok(Math.abs(a - b) < e, `${a} ≠ ${b}`);

test("67D の生値を標高に直す", () => {
  near(altitudeM(9100), 410);
  near(altitudeM(4870), -13);
});
test("CAN の 67D から標高を読む", () => {
  const p = createCanSignalParser(1000);
  p.feed("3000,67D,0,8,238C000000000000\n"); // 0x238C = 9100
  const { altitude: a } = p.finish();
  assert.equal(a.length, 1);
  assert.equal(a[0].t, 2);
  near(a[0].m, 410);
});
test("短すぎる 67D は捨てる", () => {
  const p = createCanSignalParser(0);
  p.feed("0,67D,0,1,23\n");
  assert.deepEqual(p.finish().altitude, []);
});
test("車速から走行距離を、67D から標高を出す", () => {
  const p = buildElevationProfile({ speed, altitude }, []);
  assert.equal(p.source, "can");
  near(p.totalKm, 2);
  assert.deepEqual([p.minM, p.maxM], [100, 220]);
});
test("標高が車速より遅れて始まっても、距離は 0 から始まる", () => {
  const p = buildElevationProfile({ speed, altitude: altitude.slice(60) }, []);
  assert.equal(p.points[0].km, 0);
  near(p.totalKm, 1);
});
test("1 点だけの飛びは除く", () => {
  const a = altitude.map((q) => (q.t === 50 ? { t: 50, m: 900 } : q));
  assert.equal(buildElevationProfile({ speed, altitude: a }, []).maxM, 220);
});
test("67D が無ければ GPS の高さで代え、source で分かるようにする", () => {
  const track = [0, 1, 2].map((i) => ({ t: i * 10, lat: 35.6 + i * 0.001, lon: 139.7, alt: 50 + i }));
  const p = buildElevationProfile(null, track);
  assert.equal(p.source, "gps");
  near(p.totalKm, 0.222, 0.002);
  assert.deepEqual([p.minM, p.maxM], [50, 52]);
});
test("停車中の GPS の揺れは距離に数えない", () => {
  const track = Array.from({ length: 50 }, (_, i) => ({ t: i, lat: 35.6 + (i % 2) * 0.00001, lon: 139.7, alt: 50 }));
  assert.equal(buildElevationProfile(null, track).totalKm, 0);
});
test("標高も GPS も無ければ null", () => {
  assert.equal(buildElevationProfile(null, []), null);
  assert.equal(buildElevationProfile({ speed, altitude: [] }, [{ t: 0, lat: 35, lon: 139 }, { t: 1, lat: 35, lon: 139 }]), null);
});
test("KML の高さを読む。無い点には付けない", () => {
  const kml = "<when>1970-01-01T00:00:01Z</when><gx:coord>139.7 35.6 61.5</gx:coord><when>1970-01-01T00:00:02Z</when><gx:coord>139.7 35.6</gx:coord>";
  const t = parseKmlTrack(kml, 0);
  assert.equal(t[0].alt, 61.5);
  assert.equal("alt" in t[1], false);
});
test("再生位置の標高は両隣から補う。範囲の外は端に留める", () => {
  const p = buildElevationProfile({ speed, altitude }, []);
  near(elevationAt(p, 60.5).m, 160.5);
  near(elevationAt(p, 60.5).km, 1.008);
  assert.equal(elevationAt(p, -3).km, 0);
  near(elevationAt(p, 500).km, 2);
});
test("標高が 5 秒より長く途切れた所は、取れていない扱いにする", () => {
  const p = buildElevationProfile({ speed, altitude: altitude.filter((q) => q.t < 40 || q.t > 80) }, []);
  assert.equal(elevationAt(p, 30).verified, true);
  assert.equal(elevationAt(p, 60).verified, false);
  assert.equal(elevationAt(p, 130).verified, false);
});
test("平らな道の数 m の差を、枠いっぱいの山に見せない", () => {
  const flat = areaPath({ points: [{ km: 0, m: 10 }, { km: 1, m: 15 }], minM: 10, maxM: 15, totalKm: 1 });
  const ys = [...flat.matchAll(/,([\d.]+)/g)].map((m) => Number(m[1])).filter((y) => y < 100);
  assert.ok(Math.max(...ys) - Math.min(...ys) < 15, flat);
});
test("走行距離から、その地点を通った時刻を求める。端の外は端に留める", () => {
  const p = buildElevationProfile({ speed, altitude }, []);
  near(timeAtKm(p, 1), 60);
  near(timeAtKm(p, 1.0083), 60.5);
  assert.equal(timeAtKm(p, -1), 0);
  assert.equal(timeAtKm(p, 99), 120);
});
test("停車した地点を指したら、着いた時刻にする", () => {
  const stop = speed.map((q) => (q.t > 40 && q.t <= 80 ? { ...q, kmh: 0 } : q));
  const p = buildElevationProfile({ speed: stop, altitude }, []);
  const at60 = elevationAt(p, 60).km;
  near(timeAtKm(p, at60), 41, 0.1);
});
