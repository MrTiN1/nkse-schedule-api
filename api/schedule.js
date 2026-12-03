import { getDocumentProxy } from "unpdf";

const DEFAULT_GROUP = "ОП-41-23";
const DEFAULT_SHIFT = 2;
const SCHEDULE_PAGE = "https://nvrnkse.gosuslugi.ru/grafik-zanyatiy/";

// Звонки НКСЭ: 2-я смена (Пн–Чт, Сб)
const BELLS_SHIFT2_REGULAR = {
  4: "13:10–14:30",
  5: "14:50–16:10",
  6: "16:20–17:40",
  7: "17:50–19:10"
};

// Звонки НКСЭ: 2-я смена (Пятница)
const BELLS_SHIFT2_FRIDAY = {
  4: "13:30–14:30",
  5: "14:50–16:10",
  6: "16:20–17:40",
  7: "17:50–19:10"
};

// Звонки НКСЭ: 1-я смена (на случай ?shift=1)
const BELLS_SHIFT1_REGULAR = {
  1: "08:10–09:30",
  2: "09:40–11:00",
  3: "11:20–12:40"
};
const BELLS_SHIFT1_FRIDAY = {
  1: "08:10–09:30",
  2: "09:40–11:00",
  3: "11:20–12:20"
};

const DAYS = [
  { key: "вс", name: "Воскресенье", re: /воскресень/i },
  { key: "пн", name: "Понедельник", re: /понедельник/i },
  { key: "вт", name: "Вторник", re: /вторник/i },
  { key: "ср", name: "Среда", re: /сред[аыу]/i },
  { key: "чт", name: "Четверг", re: /четверг/i },
  { key: "пт", name: "Пятница", re: /пятниц/i },
  { key: "сб", name: "Суббота", re: /[сc]уббот/i } // учитываем латинскую "C" на сайте
];

const FETCH_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36",
  "Cache-Control": "no-cache"
};

// ============================================
// ВРЕМЯ И ВЫБОР ДНЯ НЕДЕЛИ (МСК)
// ============================================

function getMoscowNow() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Moscow",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hour12: false
  }).formatToParts(new Date());

  const map = Object.fromEntries(parts.map(p => [p.type, p.value]));
  const dowMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

  return {
    dow: dowMap[map.weekday],
    hour: parseInt(map.hour, 10),
    minute: parseInt(map.minute, 10),
    timeStr: `${map.hour}:${map.minute}`
  };
}

function resolveTargetDay(dayParam, msk) {
  const q = String(dayParam || "auto").trim().toLowerCase();

  if (q === "today" || q === "сегодня") return { dow: msk.dow, isAuto: false };
  if (q === "tomorrow" || q === "завтра") return { dow: (msk.dow + 1) % 7, isAuto: false };

  const aliases = {
    "вс": 0, "воскресенье": 0, "sun": 0,
    "пн": 1, "понедельник": 1, "mon": 1,
    "вт": 2, "вторник": 2, "tue": 2,
    "ср": 3, "среда": 3, "wed": 3,
    "чт": 4, "четверг": 4, "thu": 4,
    "пт": 5, "пятница": 5, "fri": 5,
    "сб": 6, "суббота": 6, "sat": 6
  };
  if (q in aliases) return { dow: aliases[q], isAuto: false };

  // Авторежим: после 19:15 (конец 7-й пары) показываем завтрашний день
  const afterShift = msk.hour > 19 || (msk.hour === 19 && msk.minute >= 15);
  return { dow: afterShift ? (msk.dow + 1) % 7 : msk.dow, isAuto: true };
}

// ============================================
// ПОИСК PDF ПО КОРПУСУ, СМЕНЕ И ДНЮ НЕДЕЛИ
// ============================================

async function fetchText(url) {
  const res = await fetch(url, {
    headers: FETCH_HEADERS,
    signal: AbortSignal.timeout(12000)
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return await res.text();
}

function resolveURL(href, base) {
  if (!href) return null;
  href = href.trim().replace(/&amp;/g, "&");
  if (!href || href.startsWith("#") || /^(?:javascript|mailto|tel):/i.test(href)) return null;
  try {
    return new URL(href, base).href;
  } catch {
    return null;
  }
}

function stripTags(s) {
  return String(s || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractDirectPdfFromHtml(html, baseUrl) {
  const clean = String(html || "").replace(/\\\//g, "/");
  const re = /(?:(?:href|src|data-url|data-href)\s*=\s*["']([^"']+\.pdf(?:\?[^"']*)?)["'])|(https?:\/\/[^\s"'<>\\]+\.pdf(?:\?[^"']*)?)|(\/netcat_files\/[^\s"'<>\\]+\.pdf(?:\?[^"']*)?)/gi;
  let m;
  while ((m = re.exec(clean)) !== null) {
    const full = resolveURL(m[1] || m[2] || m[3], baseUrl);
    if (full && full.startsWith("https://")) return full;
  }
  return null;
}

async function findShiftPdfCandidates(shift, targetDow, campusFilter) {
  const html = await fetchText(SCHEDULE_PAGE);
  const body = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<nav[\s\S]*?<\/nav>/gi, " ")
    .replace(/<footer[\s\S]*?<\/footer>/gi, " ");

  // Собираем маркеры разделов с их позициями в HTML
  const markers = [];
  const addMarkers = (re, type, valueFn) => {
    let m;
    while ((m = re.exec(body)) !== null) {
      markers.push({ index: m.index, type, value: valueFn(m) });
    }
  };

  addMarkers(/(?:^|[^0-9])([12])\s*(?:-?[йы]?\s*)?корпус|корпус\s*№?\s*([12])/gi, "section", m => `campus_${m[1] || m[2]}`);
  addMarkers(/заочн[а-я]+\s+обучен|дистанционн[а-я]+\s+обучен/gi, "section", () => "other");
  addMarkers(/(?:^|[^0-9])([12])\s*(?:-?[яа]?\s*)?смен/gi, "shift", m => parseInt(m[1], 10));
  markers.sort((a, b) => a.index - b.index);

  const dayObj = DAYS[targetDow];
  const anchorRe = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  const rawCandidates = [];

  let m;
  while ((m = anchorRe.exec(body)) !== null) {
    const url = resolveURL(m[1], SCHEDULE_PAGE);
    if (!url) continue;

    const text = stripTags(m[2]);
    if (!dayObj.re.test(text)) continue;

    // Определяем ближайшие предшествующие маркеры раздела и смены
    let section = "campus_1";
    let curShift = null;
    for (const mk of markers) {
      if (mk.index > m.index) break;
      if (mk.type === "section") {
        section = mk.value;
        curShift = null;
      } else if (mk.type === "shift") {
        curShift = mk.value;
      }
    }

    if (section === "other") continue;
    if (curShift !== shift) continue;

    const campusNum = section === "campus_2" ? 2 : 1;
    if (campusFilter && campusNum !== campusFilter) continue;

    rawCandidates.push({
      campus: campusNum,
      shift: curShift,
      text,
      url
    });
  }

  // Если ссылка ведёт на страницу документа (.html), добираемся до .pdf внутри неё
  const resolved = [];
  const seen = new Set();

  for (const cand of rawCandidates) {
    let pdfUrl = cand.url;
    if (!/\.pdf(?:\?|$)/i.test(pdfUrl)) {
      try {
        const subHtml = await fetchText(pdfUrl);
        const found = extractDirectPdfFromHtml(subHtml, pdfUrl);
        if (found) pdfUrl = found;
        else continue;
      } catch {
        continue;
      }
    }

    if (!seen.has(pdfUrl)) {
      seen.add(pdfUrl);
      resolved.push({ ...cand, pdfUrl });
    }
  }

  return resolved;
}

// ============================================
// ПАРСИНГ PDF (АВТООПРЕДЕЛЕНИЕ КОЛОНОК / СТРОК)
// ============================================

function multiplyTransform(m1, m2) {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5]
  ];
}

function normGroup(s) {
  return String(s || "")
    .toUpperCase()
    .replace(/Ё/g, "Е")
    .replace(/A/g, "А").replace(/B/g, "В").replace(/C/g, "С")
    .replace(/E/g, "Е").replace(/H/g, "Н").replace(/K/g, "К")
    .replace(/M/g, "М").replace(/O/g, "О").replace(/P/g, "Р")
    .replace(/T/g, "Т").replace(/X/g, "Х")
    .replace(/[–—−]/g, "-")
    .replace(/\s+/g, "")
    .trim();
}

function parseLessonNum(str) {
  const s = String(str || "").trim();
  const arab = s.match(/^(?:([1-8])\s*пара|пара\s*([1-8])|([1-8])(?:\s*[-–—.]|$))/i);
  if (arab) return parseInt(arab[1] || arab[2] || arab[3], 10);

  const rom = s.match(/^(VIII|VII|VI|IV|V|III|II|I)(?:\s*пара|\b)/i);
  if (rom) {
    const map = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8 };
    return map[rom[1].toUpperCase()] || null;
  }
  return null;
}

function isGroupHeaderToken(rawStr) {
  const n = normGroup(rawStr);
  // НКСЭ: ОП-41-23, БУ-31, ПГС-21-24, ИСиП-32-23 и т.п.
  return /^[А-Я]{1,5}-\d{2}(?:-\d{2})?[А-Я]?$/.test(n) || /^[1-6]-[А-Я0-9]{1,5}-[1-9]$/.test(n);
}

function buildLines(items) {
  const sorted = [...items].sort((a, b) =>
    Math.abs(a.y - b.y) > 5 ? a.y - b.y : a.x - b.x
  );
  const lines = [];
  for (const it of sorted) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.y - it.y) <= 5) {
      last.text += " " + it.str;
    } else {
      lines.push({ y: it.y, text: it.str });
    }
  }
  return lines.map(l => l.text.replace(/\s+/g, " ").trim()).filter(Boolean);
}

async function extractGroupFromPDF(pdfBytes, groupName) {
  const TARGET_NORM = normGroup(groupName);
  const pdf = await getDocumentProxy(pdfBytes);

  let foundResult = null;
  let debugSample = [];

  try {
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const viewport = page.getViewport({ scale: 1.0 });
      const content = await page.getTextContent();

      const rawItems = [];
      for (const it of content.items) {
        const text = (it.str || "").replace(/\s+/g, " ").trim();
        if (!text) continue;
        const tx = multiplyTransform(viewport.transform, it.transform);
        const x = tx[4];
        const y = tx[5];
        const h = Math.hypot(tx[2], tx[3]) || 10;
        const w = Math.abs(it.width || 0) || (text.length * h * 0.5);
        rawItems.push({ str: text, x, y, w, h, cx: x + w / 2 });
      }

      rawItems.sort((a, b) => (Math.abs(a.y - b.y) > 4 ? a.y - b.y : a.x - b.x));
      const merged = [];
      for (const it of rawItems) {
        const prev = merged[merged.length - 1];
        if (
          prev &&
          Math.abs(prev.y - it.y) <= 4 &&
          it.x >= prev.x - 2 &&
          it.x - (prev.x + prev.w) <= 6
        ) {
          const gap = it.x - (prev.x + prev.w);
          prev.str += (gap > 1.5 ? " " : "") + it.str;
          prev.w = Math.max(prev.w, (it.x + it.w) - prev.x);
          prev.cx = prev.x + prev.w / 2;
        } else {
          merged.push({ ...it });
        }
      }

      if (p === 1) {
        debugSample = merged.slice(0, 60).map(i => ({ s: i.str, x: Math.round(i.x), y: Math.round(i.y) }));
      }

      // Ищем точное совпадение группы (или токен, содержащий ОП-41-23)
      const target =
        merged.find(it => normGroup(it.str) === TARGET_NORM) ||
        merged.find(it => {
          const n = normGroup(it.str);
          return n.includes(TARGET_NORM) && n.length <= TARGET_NORM.length + 12;
        });

      if (!target) {
        page.cleanup();
        continue;
      }

      // Дата на странице (если указана в заголовке или подвале)
      const dateRe = /(\d{1,2}\s+(?:января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)|\d{2}\.\d{2}\.\d{2,4})/i;
      const dateHit = merged.find(it => dateRe.test(it.str));
      let dateText = "";
      if (dateHit) {
        dateText = merged
          .filter(it => Math.abs(it.y - dateHit.y) <= 8)
          .sort((a, b) => a.x - b.x)
          .map(it => it.str)
          .join(" ")
          .replace(/^\*\s*/, "")
          .trim();
      }

      // Определяем ориентацию таблицы: группы в столбцах или в строках
      const horizHeaders = merged.filter(it =>
        Math.abs(it.y - target.y) <= 35 &&
        (isGroupHeaderToken(it.str) || normGroup(it.str).includes(TARGET_NORM))
      ).sort((a, b) => a.cx - b.cx);

      const vertHeaders = merged.filter(it =>
        Math.abs(it.x - target.x) <= 45 &&
        (isGroupHeaderToken(it.str) || normGroup(it.str).includes(TARGET_NORM))
      ).sort((a, b) => a.y - b.y);

      const isColumnLayout = horizHeaders.length >= vertHeaders.length;
      let lessons = [];

      if (isColumnLayout) {
        // === ТАБЛИЦА С ГРУППАМИ В КОЛОНКАХ ===
        let leftH = null;
        let rightH = null;
        for (const h of horizHeaders) {
          if (h.cx < target.cx - 18) leftH = h;
          else if (h.cx > target.cx + 18 && !rightH) rightH = h;
        }

        const approxW =
          (leftH && rightH) ? (rightH.cx - leftH.cx) / 2 :
          leftH ? (target.cx - leftH.cx) :
          rightH ? (rightH.cx - target.cx) : 95;

        const colLeft = leftH ? (leftH.cx + target.cx) / 2 : (target.cx - approxW / 2);
        const colRight = rightH ? (target.cx + rightH.cx) / 2 : (target.cx + approxW / 2);

        // Если на странице две таблицы друг под другом, ограничиваем низ следующей шапкой групп
        const nextBand = merged.find(it =>
          it.y > target.y + 80 &&
          Math.abs(it.cx - target.cx) <= approxW * 0.6 &&
          isGroupHeaderToken(it.str)
        );
        const bottomY = nextBand ? nextBand.y - 10 : viewport.height - 5;

        const firstGroupX = horizHeaders.length ? Math.min(...horizHeaders.map(h => h.x)) : colLeft;
        const leftItems = merged.filter(it =>
          it.x < firstGroupX + 25 &&
          it.y > target.y + 8 &&
          it.y < bottomY
        );

        const rowMap = new Map();
        for (const it of leftItems) {
          const num = parseLessonNum(it.str);
          if (num && !rowMap.has(num)) rowMap.set(num, it.y);
        }

        const rows = [...rowMap.entries()]
          .map(([num, y]) => ({ num, y }))
          .sort((a, b) => a.y - b.y);

        const colItems = merged.filter(it =>
          it.cx >= colLeft &&
          it.cx <= colRight &&
          it.y > target.y + 10 &&
          it.y < bottomY
        );

        if (rows.length >= 2) {
          const diffs = [];
          for (let i = 1; i < rows.length; i++) diffs.push(rows[i].y - rows[i - 1].y);
          diffs.sort((a, b) => a - b);
          const step = diffs[Math.floor(diffs.length / 2)] || 55;
          const topAligned = (rows[0].y - target.y) < step * 0.45;

          for (let i = 0; i < rows.length; i++) {
            const cur = rows[i];
            const prev = rows[i - 1];
            const next = rows[i + 1];

            let yMin, yMax;
            if (topAligned) {
              yMin = i === 0 ? target.y + 10 : cur.y - 6;
              yMax = next ? next.y - 6 : Math.min(bottomY, cur.y + step);
            } else {
              yMin = prev ? (prev.y + cur.y) / 2 : target.y + 10;
              yMax = next ? (cur.y + next.y) / 2 : Math.min(bottomY, cur.y + step / 2);
            }

            const lines = buildLines(colItems.filter(it => it.y >= yMin && it.y < yMax));
            if (lines.length) lessons.push({ num: cur.num, lines });
          }
        }

        if (lessons.length === 0 && colItems.length > 0) {
          lessons = parseSequentialBlock(buildLines(colItems));
        }
      } else {
        // === ТАБЛИЦА С ГРУППАМИ В СТРОКАХ / БЛОКАХ ===
        const idx = vertHeaders.findIndex(h => h === target);
        const nextGroup = vertHeaders[idx + 1];
        const yMin = target.y - 6;
        const yMax = nextGroup ? nextGroup.y - 6 : viewport.height - 5;

        const blockItems = merged.filter(it =>
          it !== target &&
          it.x >= target.x - 10 &&
          it.y >= yMin &&
          it.y < yMax
        );

        // Пробуем разложить по колонкам пар сверху, если они есть
        const topParaHeaders = merged.filter(it =>
          it.y < target.y - 5 &&
          it.x > target.x + 20 &&
          parseLessonNum(it.str)
        ).sort((a, b) => a.cx - b.cx);

        if (topParaHeaders.length >= 2) {
          for (let i = 0; i < topParaHeaders.length; i++) {
            const cur = topParaHeaders[i];
            const prev = topParaHeaders[i - 1];
            const next = topParaHeaders[i + 1];
            const xMin = prev ? (prev.cx + cur.cx) / 2 : target.x + target.w;
            const xMax = next ? (cur.cx + next.cx) / 2 : viewport.width;
            const cell = blockItems.filter(it => it.cx >= xMin && it.cx < xMax);
            const lines = buildLines(cell);
            if (lines.length) lessons.push({ num: parseLessonNum(cur.str), lines });
          }
        } else {
          lessons = parseSequentialBlock(buildLines(blockItems));
        }
      }

      foundResult = {
        page: p,
        layout: isColumnLayout ? "columns" : "rows",
        date: dateText,
        lessons
      };

      page.cleanup();
      break;
    }
  } finally {
    await pdf.destroy();
  }

  return { foundResult, debugSample };
}

function parseSequentialBlock(lines) {
  const lessons = [];
  let current = null;

  for (const line of lines) {
    const num = parseLessonNum(line);
    if (num && /^(?:[1-8]|VIII|VII|VI|IV|V|III|II|I)(?:\s*пара|\s*[-–—.]|\s+)/i.test(line)) {
      if (current) lessons.push(current);
      const rest = line.replace(/^(?:[1-8]|VIII|VII|VI|IV|V|III|II|I)\s*(?:пара)?[\s.:–—-]*/i, "").trim();
      current = { num, lines: rest ? [rest] : [] };
    } else if (current) {
      current.lines.push(line);
    } else {
      lessons.push({ num: null, lines: [line] });
    }
  }
  if (current) lessons.push(current);
  return lessons;
}

// ============================================
// ФОРМАТИРОВАНИЕ ПОД KWGT
// ============================================

function getBellTime(num, shift, isFriday, rawNumList) {
  if (!num) return "";
  let effectiveNum = num;

  // Если в PDF 2-й смены пары пронумерованы как 1..4 вместо 4..7 — сдвигаем на +3
  if (shift === 2 && rawNumList.length && Math.max(...rawNumList) <= 4 && Math.min(...rawNumList) >= 1) {
    effectiveNum = num + 3;
  }

  if (shift === 2) {
    const table = isFriday ? BELLS_SHIFT2_FRIDAY : BELLS_SHIFT2_REGULAR;
    return table[effectiveNum] || "";
  }
  const table = isFriday ? BELLS_SHIFT1_FRIDAY : BELLS_SHIFT1_REGULAR;
  return table[effectiveNum] || "";
}

function buildPayload({ group, shift, campus, dayObj, pdfUrl, raw, mskTime }) {
  const isFriday = dayObj.key === "пт";
  const rawNums = (raw.lessons || []).map(l => l.num).filter(Boolean);

  const lessons = (raw.lessons || []).map(item => {
    const joined = item.lines.join(" ").replace(/\s+/g, " ").trim();

    // Ищем аудиторию ("ауд. 205", "каб. 14", либо просто 3-значный номер в конце строки)
    let room = "";
    const roomExplicit = joined.match(/(?:ауд|каб)\.?\s*([0-9а-яa-z/-]+)/i);
    if (roomExplicit) {
      room = roomExplicit[1];
    } else {
      const lastLine = item.lines[item.lines.length - 1] || "";
      const roomStandalone = lastLine.match(/^(?:ауд\.?\s*)?(\d{2,3}[а-яa-z]?|спортзал|с\/з|акт\.?\s*зал)$/i);
      if (roomStandalone) room = roomStandalone[1];
    }

    // Если в самом тексте пары уже указано время (например 13.10-14.30), забираем его
    const embeddedTime = joined.match(/\b(\d{1,2}[:.]\d{2}\s*[-–—]\s*\d{1,2}[:.]\d{2})\b/);

    const cleanLines = item.lines
      .map(l => l
        .replace(/(?:ауд|каб)\.?\s*[0-9а-яa-z/-]+/gi, "")
        .replace(/\b\d{1,2}[:.]\d{2}\s*[-–—]\s*\d{1,2}[:.]\d{2}\b/g, "")
        .trim()
      )
      .filter(l => l && (!room || l.toLowerCase() !== room.toLowerCase()));

    let teacher = "";
    const subjectParts = [];

    for (let i = 0; i < cleanLines.length; i++) {
      const line = cleanLines[i];
      const next = cleanLines[i + 1] || "";

      if (/^[А-ЯЁA-Z][а-яёa-z-]+\s+[А-ЯЁA-Z]\.\s*[А-ЯЁA-Z]\.?$/.test(line)) {
        teacher = line;
      } else if (
        /^[А-ЯЁA-Z][а-яёa-z-]+$/.test(line) &&
        /^[А-ЯЁA-Z]\.\s*[А-ЯЁA-Z]\.?$/.test(next)
      ) {
        teacher = line + " " + next;
        i++;
      } else {
        subjectParts.push(line);
      }
    }

    const subject = (subjectParts.join(" ") || joined)
      .replace(/\s+/g, " ")
      .replace(/\.$/, "")
      .trim();

    const time = embeddedTime
      ? embeddedTime[1].replace(/\./g, ":").replace(/\s*[-–—]\s*/, "–")
      : getBellTime(item.num, shift, isFriday, rawNums);

    const displayNum =
      item.num && shift === 2 && rawNums.length && Math.max(...rawNums) <= 4 && Math.min(...rawNums) >= 1
        ? item.num + 3
        : item.num;

    return {
      num: displayNum,
      time,
      subject,
      teacher,
      room,
      line: `${displayNum ? displayNum + "  " : "•  "}${subject}${room ? "  ·  " + room : ""}`,
      subline: [time, teacher].filter(Boolean).join(" · ")
    };
  });

  // Короткая дата (если дата есть в PDF — берём её, иначе просто день недели)
  const dm = (raw.date || "").match(/(\d{1,2})\.(\d{2})/);
  const dateShort = dm ? `${dm[1].padStart(2, "0")}.${dm[2]} · ${dayObj.key}` : dayObj.name;

  const footerParts = [
    `${campus} корп. · ${shift} см.`,
    `обн. ${mskTime}`
  ];

  const text = lessons.length
    ? lessons.map(l => (l.subline ? `${l.line}\n     ${l.subline}` : l.line)).join("\n\n")
    : "Нет занятий";

  return {
    ok: true,
    group,
    campus,
    shift,
    day: dayObj.name,
    dateFull: raw.date || dayObj.name,
    dateShort,
    footer: footerParts.join(" · "),
    updated: mskTime,
    pdfUrl,
    count: lessons.length,
    text,
    lessons
  };
}

// ============================================
// HTTP-ОБРАБОТЧИК VERCEL
// ============================================

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");

  const group = String(req.query?.group || DEFAULT_GROUP).trim();
  const shift = parseInt(req.query?.shift || DEFAULT_SHIFT, 10) || DEFAULT_SHIFT;
  const campusFilter = req.query?.campus ? parseInt(req.query.campus, 10) : null;
  const debug = req.query?.debug === "1";
  const format = String(req.query?.format || "json").toLowerCase();

  try {
    const msk = getMoscowNow();
    const { dow, isAuto } = resolveTargetDay(req.query?.day, msk);

    // Если авторежим попал на воскресенье и пар нет — пробуем понедельник
    const daysToTry = isAuto && dow === 0 ? [0, 1] : [dow];
    const debugLog = [];

    for (const tryDow of daysToTry) {
      const dayObj = DAYS[tryDow];
      const candidates = await findShiftPdfCandidates(shift, tryDow, campusFilter);
      debugLog.push({ day: dayObj.name, candidates });

      for (const cand of candidates) {
        const pdfRes = await fetch(cand.pdfUrl, {
          headers: FETCH_HEADERS,
          signal: AbortSignal.timeout(15000)
        });
        if (!pdfRes.ok) continue;

        const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer());
        const { foundResult, debugSample } = await extractGroupFromPDF(pdfBytes, group);

        if (foundResult) {
          const payload = buildPayload({
            group,
            shift,
            campus: cand.campus,
            dayObj,
            pdfUrl: cand.pdfUrl,
            raw: foundResult,
            mskTime: msk.timeStr
          });

          res.setHeader("Cache-Control", "public, s-maxage=300, stale-while-revalidate=600");

          if (debug) {
            return res.status(200).json({ ...payload, debug: { layout: foundResult.layout, debugLog, debugSample } });
          }

          if (format === "text") {
            res.setHeader("Content-Type", "text/plain; charset=utf-8");
            return res.status(200).send(`${payload.group} · ${payload.dateShort}\n\n${payload.text}\n\n${payload.footer}`);
          }

          return res.status(200).json(payload);
        }

        if (debug) {
          debugLog.push({ notFoundIn: cand.pdfUrl, sample: debugSample.slice(0, 25) });
        }
      }
    }

    return res.status(404).json({
      ok: false,
      group,
      shift,
      error: `Группа ${group} не найдена в PDF 2-й смены на выбранный день`,
      ...(debug ? { debugLog } : {})
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      group,
      error: err?.message || String(err)
    });
  }
}
