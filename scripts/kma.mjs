// 건우 산책 위젯용 기상청 단기예보 → forecast.json (GitHub Actions에서 실행)
// 인증키는 저장소 Secret KMA_KEY에만 둡니다. 이 파일과 forecast.json에는 키가 없습니다.
// 출력 (표준출력, JSON): hours = 앞으로 약 15시간 시간별 예보, days = 날짜별 06~22시 비·눈 칸과 그날 날씨

const LAT = 37.6150, LON = 127.0656;           // 석계역
const BASE = (process.env.KMA_BASE || "http://apis.data.go.kr") + "/1360000/VilageFcstInfoService_2.0/";   // https는 해외(GitHub 서버)에서 연결이 막혀 http 시도
const HOUR = 3600000, KST = 9 * HOUR;

// 위경도 -> 기상청 격자 (기상청 공개 LCC 변환식). 석계역 = (61, 128)
function toGrid(lat, lon) {
  const RE = 6371.00877, GRID = 5.0, SLAT1 = 30.0, SLAT2 = 60.0, OLON = 126.0, OLAT = 38.0, XO = 43, YO = 136, D = Math.PI / 180;
  const re = RE / GRID, s1 = SLAT1 * D, s2 = SLAT2 * D, olon = OLON * D, olat = OLAT * D;
  let sn = Math.tan(Math.PI * 0.25 + s2 * 0.5) / Math.tan(Math.PI * 0.25 + s1 * 0.5);
  sn = Math.log(Math.cos(s1) / Math.cos(s2)) / Math.log(sn);
  let sf = Math.tan(Math.PI * 0.25 + s1 * 0.5); sf = Math.pow(sf, sn) * Math.cos(s1) / sn;
  let ro = Math.tan(Math.PI * 0.25 + olat * 0.5); ro = re * sf / Math.pow(ro, sn);
  let ra = Math.tan(Math.PI * 0.25 + lat * D * 0.5); ra = re * sf / Math.pow(ra, sn);
  let theta = lon * D - olon; if (theta > Math.PI) theta -= 2 * Math.PI; if (theta < -Math.PI) theta += 2 * Math.PI; theta *= sn;
  return { nx: Math.floor(ra * Math.sin(theta) + XO + 0.5), ny: Math.floor(ro - ra * Math.cos(theta) + YO + 0.5) };
}

const pad = n => String(n).padStart(2, "0");
const ymd = d => d.getUTCFullYear() + pad(d.getUTCMonth() + 1) + pad(d.getUTCDate());   // d는 KST로 옮긴 Date

// 단기예보: 02,05,08,11,14,17,20,23시 발표, 약 10분 뒤 제공
function vilageBase(now) {
  const k = new Date(now + KST - 15 * 60000);
  const h = [23, 20, 17, 14, 11, 8, 5, 2].find(x => x <= k.getUTCHours());
  if (h === undefined) { const y = new Date(k.getTime() - 24 * HOUR); return { date: ymd(y), time: "2300" }; }
  return { date: ymd(k), time: pad(h) + "00" };
}
// 초단기예보: 매시 30분 발표, 45분 이후 제공
function ultraBase(now) {
  const k = new Date(now + KST - 45 * 60000);
  return { date: ymd(k), time: pad(k.getUTCHours()) + "30" };
}

async function page(op, base, grid, key, no) {
  const url = BASE + op + "?serviceKey=" + encodeURIComponent(key) + "&pageNo=" + no + "&numOfRows=1000&dataType=JSON&base_date=" + base.date + "&base_time=" + base.time + "&nx=" + grid.nx + "&ny=" + grid.ny;
  let last;
  for (let i = 0; i < 2; i++) {   // 기상청 API는 해외(GitHub 서버)에서 연결이 안 될 때가 있다. 같은 서버에서는 계속 안 되므로 2번만 하고, 워크플로가 다른 서버에서 다시 돌린다
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
      const text = await r.text();
      let j; try { j = JSON.parse(text); } catch { throw new Error(op + " HTTP " + r.status + " (JSON 아님: " + text.slice(0, 120).replace(/\s+/g, " ") + ")"); }
      const code = j?.response?.header?.resultCode;
      if (code !== "00") throw new Error(op + " " + (code ?? "bad") + " " + (j?.response?.header?.resultMsg ?? "") + " | " + text.slice(0, 200).split(key).join("***").split(encodeURIComponent(key)).join("***").replace(/\s+/g, " "));
      return { items: j.response.body.items.item ?? [], total: +j.response.body.totalCount || 0 };
    } catch (e) { last = e; await new Promise(r => setTimeout(r, 3000)); }
  }
  throw last;
}
// 단기예보는 +4~5일까지라 1000줄을 넘으므로 쪽을 나눠 받는다
async function call(op, base, grid, key) {
  const first = await page(op, base, grid, key, 1), items = [...first.items];
  for (let no = 2; items.length < first.total && no <= 4; no++) items.push(...(await page(op, base, grid, key, no)).items);
  return items;
}

// "강수없음" "1mm 미만" "1.0mm" "30.0~50.0mm" "50.0mm 이상" / "적설없음" "1cm 미만" "5.0cm"
const amount = v => { const s = String(v ?? ""); if (!s || /없음/.test(s)) return 0; if (/미만/.test(s)) return 0.5; const n = parseFloat(s); return isNaN(n) ? 0 : n; };
// 강수형태: 0 없음 1 비 2 비/눈 3 눈 4 소나기 5 빗방울 6 빗방울눈날림 7 눈날림
const kindOf = pty => ({ 1: "비", 2: "진눈깨비", 3: "눈", 4: "소나기", 5: "빗방울", 6: "진눈깨비", 7: "눈날림" })[+pty] ?? null;
const chill = (t, v) => (t <= 10 && v > 1.3 ? 13.12 + 0.6215 * t - 11.37 * Math.pow(v * 3.6, 0.16) + 0.3965 * t * Math.pow(v * 3.6, 0.16) : t);
const atOf = (date, time) => Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8), +time.slice(0, 2)) - KST;

let key = (process.env.KMA_KEY || "").trim();
if (/%[0-9A-Fa-f]{2}/.test(key)) { try { key = decodeURIComponent(key); } catch {} }   // Encoding 키를 넣어도 동작하도록
if (!key) { console.error("KMA_KEY secret이 없습니다"); process.exit(1); }
const now = Date.now(), grid = toGrid(LAT, LON), vb = vilageBase(now), ub = ultraBase(now);
const [vil, ult] = await Promise.all([call("getVilageFcst", vb, grid, key), call("getUltraSrtFcst", ub, grid, key).catch(e => { console.error("초단기 실패:", e.message); return []; })]);

const byAt = new Map(), slot = at => { if (!byAt.has(at)) byAt.set(at, { at }); return byAt.get(at); };
for (const it of vil) {
  const h = slot(atOf(it.fcstDate, it.fcstTime)), v = it.fcstValue;
  if (it.category === "TMP") h.temp = +v; else if (it.category === "POP") h.prob = +v; else if (it.category === "PTY") h.pty = +v;
  else if (it.category === "PCP") h.mm = amount(v); else if (it.category === "SNO") h.snow = amount(v); else if (it.category === "WSD") h.wsd = +v; else if (it.category === "SKY") h.sky = +v;
}
// 앞쪽 6시간은 더 정밀한 초단기예보로 덮어쓰기 (강수확률 POP은 단기예보 값 유지)
for (const it of ult) {
  const h = slot(atOf(it.fcstDate, it.fcstTime)), v = it.fcstValue;
  if (it.category === "T1H") h.temp = +v; else if (it.category === "PTY") h.pty = +v; else if (it.category === "RN1") h.mm = amount(v); else if (it.category === "WSD") h.wsd = +v; else if (it.category === "SKY") h.sky = +v;
}
const hours = [...byAt.values()].filter(h => h.at >= now - HOUR && h.temp != null).sort((a, b) => a.at - b.at).slice(0, 16).map(h => {
  const kind = kindOf(h.pty);
  return { at: h.at, temp: h.temp, feels: Math.round(chill(h.temp, h.wsd ?? 0) * 10) / 10, prob: h.prob ?? (kind ? 60 : 0), mm: h.mm ?? 0, snow: h.snow ?? (kind === "눈" || kind === "눈날림" ? 0.5 : 0), kind, wsd: h.wsd ?? null, sky: h.sky ?? null };
});
if (hours.length < 6) { console.error("시간별 예보가 너무 적습니다: " + hours.length); process.exit(1); }

// 날짜별 06~22시 (17칸): 2 = 비·눈 (강수형태 있음), 1 = 가능 (강수확률 30% 이상), 0 = 없음, - = 예보 없음
// 3시간 간격으로만 나오는 먼 날은 가장 가까운 앞 예보로 채운다
const slots = [...byAt.values()].filter(h => h.prob != null || h.pty != null).sort((a, b) => a.at - b.at);
const slotAt = at => { let s = null; for (const h of slots) { if (h.at <= at && at - h.at < 3 * HOUR) s = h; if (h.at > at) break; } return s; };
const codeAt = at => { const s = slotAt(at); if (!s) return "-"; return (s.pty ?? 0) > 0 ? "2" : (s.prob ?? 0) >= 30 ? "1" : "0"; };
// 그날 06~22시의 날씨: 최저·최고 기온(lo, hi), 하늘(sky: 0 맑음, 1 구름많음, 2 흐림), 강수 종류(kind: 비, 눈, 비·눈)
const dayKind = list => {
  const p = list.map(h => h.pty ?? 0).filter(x => x > 0);
  if (!p.length) return null;
  const snow = p.some(x => x === 3 || x === 7), rain = p.some(x => x === 1 || x === 4 || x === 5), mix = p.some(x => x === 2 || x === 6);
  return mix || (snow && rain) ? "비·눈" : snow ? "눈" : "비";
};
const today = new Date(now + KST), days = [];
for (let d = 0; d < 6; d++) {
  const base = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + d) - KST;
  const h = Array.from({ length: 17 }, (_, i) => codeAt(base + (6 + i) * HOUR)).join("");
  if (!/[012]/.test(h)) continue;
  const inDay = [...byAt.values()].filter(x => x.at >= base + 6 * HOUR && x.at <= base + 22 * HOUR);
  const temps = inDay.map(x => x.temp).filter(t => t != null), skies = inDay.map(x => x.sky).filter(s => s != null);
  const avg = skies.length ? skies.reduce((a, b) => a + b, 0) / skies.length : null;
  days.push({ at: base, h, p: Array.from({ length: 17 }, (_, i) => slotAt(base + (6 + i) * HOUR)?.prob ?? null),   // p: 시간별 강수확률 그대로 (판정 기준은 위젯이 정한다)
    lo: temps.length >= 5 ? Math.min(...temps) : null, hi: temps.length >= 5 ? Math.max(...temps) : null,
    sky: avg == null ? null : avg < 2 ? 0 : avg < 3.5 ? 1 : 2, kind: dayKind(inDay) });
}
process.stdout.write(JSON.stringify({ source: "기상청", v: 2, grid, vilage: vb, ultra: ub, at: now, hours, days }) + "\n");
