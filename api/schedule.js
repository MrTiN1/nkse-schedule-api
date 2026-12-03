const DEFAULT_GROUP = "ОП-41-23";
const DEFAULT_CAMPUS = 1; // 1 -> A, 2 -> B
const DEFAULT_SHIFT = 2;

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

// Звонки НКСЭ: 1-я смена (если запросить ?shift=1)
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
  { key: "вс", slug: "vs", name: "Воскресенье" },
  { key: "пн", slug: "pn", name: "Понедельник" },
  { key: "вт", slug: "vt", name: "Вторник" },
  { key: "ср", slug: "sr", name: "Среда" },
  { key: "чт", slug: "ch", name: "Четверг" },
  { key: "пт", slug: "pt", name: "Пятница" },
  { key: "сб", slug: "sb", name: "Суббота" }
];

const FETCH_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36",
  "Accept": "text/html,application/xhtml+xml,*/*;q=0.8",
  "Accept-Language": "ru-RU,ru;q=0.9",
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
    "вс": 0, "воскресенье": 0, "sun": 0, "vs": 0,
    "пн": 1, "понедельник": 1, "mon": 1, "pn": 1,
    "вт": 2, "вторник": 2, "tue": 2, "vt": 2,
    "ср": 3, "среда": 3, "wed": 3, "sr": 3,
    "чт": 4, "четверг": 4, "thu": 4, "ch": 4,
    "пт": 5, "пятница": 5, "fri": 5, "pt": 5,
    "сб": 6, "суббота": 6, "sat": 6, "sb": 6
  };
  if (q in aliases) return { dow: aliases[q], isAuto: false };

  // После 19:15 (конец 7-й пары) показываем завтрашний день
  const afterShift = msk.hour > 19 || (msk.hour === 19 && msk.minute >= 15);
  return { dow: afterShift ? (msk.dow + 1) % 7 : msk.dow, isAuto: true };
}

// ============================================
// ЗАГРУЗКА HTML С АВТООПРЕДЕЛЕНИЕМ КОДИРОВКИ
// ============================================

function decodeHtmlBytes(bytes, contentType = "") {
  const ct = String(contentType || "").toLowerCase();
  const asciiHead = new TextDecoder("latin1").decode(bytes.slice(0, 2048)).toLowerCase();

  const wantsWin1251 =
    ct.includes("1251") ||
    /charset\s*=\s*["']?\s*(?:windows-1251|cp1251)/i.test(asciiHead);

  if (wantsWin1251) {
    try {
      return { html: new TextDecoder("windows-1251").decode(bytes), encoding: "windows-1251" };
    } catch {
      // fallback ниже
    }
  }

  const utf8 = new TextDecoder("utf-8").decode(bytes);
  const badChars = (utf8.match(/\uFFFD/g) || []).length;
  const hasCyrillic = /[А-Яа-яЁё]/.test(utf8);

  if (badChars > 5 || !hasCyrillic) {
    try {
      const win = new TextDecoder("windows-1251").decode(bytes);
      if (/[А-Яа-яЁё]/.test(win)) {
        return { html: win, encoding: "windows-1251" };
      }
    } catch {
      // ignore
    }
  }

  return { html: utf8, encoding: "utf-8" };
}

async function fetchScheduleHtml(campus, shift, daySlug) {
  const prefix = campus === 1 ? "A" : "B";
  const path = `/html_pages/${prefix}_${shift}_${daySlug}.htm`;
  const urls = [
    `https://do.nkse.ru${path}`,
    `http://do.nkse.ru${path}`
  ];

  let lastErr = null;
  for (const url of urls) {
    try {
      const res = await fetch(url, {
        headers: FETCH_HEADERS,
        signal: AbortSignal.timeout(10000)
      });
      if (!res.ok) {
        lastErr = new Error(`HTTP ${res.status} for ${url}`);
        continue;
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      const { html, encoding } = decodeHtmlBytes(bytes, res.headers.get("content-type"));
      return { url, html, encoding };
    } catch (e) {
      lastErr = e;
    }
  }

  throw lastErr || new Error(`Не удалось загрузить ${path}`);
}

// ============================================
// ПАРСЕР HTML-ТАБЛИЦ (С ПОДДЕРЖКОЙ COLSPAN / ROWSPAN)
// ============================================

function decodeEntities(str) {
  return String(str || "")
    .replace(/&nbsp;|&#160;|\u00A0/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&laquo;/gi, "«")
    .replace(/&raquo;/gi, "»")
    .replace(/&ndash;/gi, "–")
    .replace(/&mdash;/gi, "—")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(parseInt(n, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

function htmlCellToLines(cellHtml) {
  const prepared = String(cellHtml || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ");

  return decodeEntities(prepared)
    .split("\n")
    .map(l => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

function parseTables(html) {
  const tables = [];
  const tableRe = /<table\b[^>]*>([\s\S]*?)<\/table>/gi;
  let tm;

  while ((tm = tableRe.exec(html)) !== null) {
    const tableHtml = tm[1];
    const grid = [];
    const rowRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
    let rm;
    let r = 0;

    while ((rm = rowRe.exec(tableHtml)) !== null) {
      if (!grid[r]) grid[r] = [];
      let c = 0;
      const cellRe = /<(td|th)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
      let cm;

      while ((cm = cellRe.exec(rm[1])) !== null) {
        while (grid[r][c]) c++;

        const attrs = cm[2] || "";
        const rsMatch = attrs.match(/rowspan\s*=\s*["']?(\d+)/i);
        const csMatch = attrs.match(/colspan\s*=\s*["']?(\d+)/i);
        const rowSpan = Math.max(1, rsMatch ? parseInt(rsMatch[1], 10) : 1);
        const colSpan = Math.max(1, csMatch ? parseInt(csMatch[1], 10) : 1);

        const lines = htmlCellToLines(cm[3]);
        const text = lines.join(" ").trim();
        const cellObj = { row: r, col: c, rowSpan, colSpan, lines, text };

        for (let dr = 0; dr < rowSpan; dr++) {
          if (!grid[r + dr]) grid[r + dr] = [];
          for (let dc = 0; dc < colSpan; dc++) {
            grid[r + dr][c + dc] = cellObj;
          }
        }
        c += colSpan;
      }
      r++;
    }

    if (grid.length > 0) {
      tables.push(grid);
    }
  }

  return tables;
}

// ============================================
// ПОИСК ГРУППЫ ОП-41-23 В ТАБЛИЦЕ
// ============================================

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

function isGroupToken(str) {
  const n = normGroup(str);
  return /^[А-Я]{1,5}-\d{2}(?:-\d{2})?[А-Я]?$/.test(n) || /^[1-6]-[А-Я0-9]{1,5}-[1-9]$/.test(n);
}

function parseLessonNum(str) {
  const s = String(str || "").trim();
  if (!s) return null;
  if (/^\d{1,2}[:.]\d{2}/.test(s)) return null;

  const arab = s.match(/^(?:([1-8])\s*пара|пара\s*([1-8])|([1-8])(?:\s*[-–—.)]|$))/i);
  if (arab) return parseInt(arab[1] || arab[2] || arab[3], 10);

  const rom = s.match(/^(VIII|VII|VI|IV|V|III|II|I)(?:\s*пара|$)/i);
  if (rom) {
    const map = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8 };
    return map[rom[1].toUpperCase()] || null;
  }
  return null;
}

function extractDateFromHtml(html) {
  const plain = htmlCellToLines(html).join(" ");
  const m1 = plain.match(/(\d{1,2}\s+(?:января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)(?:\s+\d{4}\s*г?\.?)?)/i);
  if (m1) return m1[1].trim();
  const m2 = plain.match(/(\d{2}\.\d{2}\.\d{2,4})/);
  if (m2) return m2[1].trim();
  return "";
}

function extractGroupFromTables(tables, groupName) {
  const TARGET_NORM = normGroup(groupName);

  for (const grid of tables) {
    let target = null;
    for (let r = 0; r < grid.length; r++) {
      for (let c = 0; c < (grid[r] || []).length; c++) {
        const cell = grid[r][c];
        if (!cell || cell.row !== r || cell.col !== c) continue;
        const n = normGroup(cell.text);
        if (n === TARGET_NORM || (n.includes(TARGET_NORM) && n.length <= TARGET_NORM.length + 10)) {
          target = cell;
          break;
        }
      }
      if (target) break;
    }

    if (!target) continue;

    const colStart = target.col;
    let colEnd = target.col + target.colSpan - 1;

    // Если справа примыкает колонка аудитории без заголовка группы
    const rightHeader = (grid[target.row] || [])[colEnd + 1];
    const rightSub = (grid[target.row + target.rowSpan] || [])[colEnd + 1];
    if (
      rightHeader &&
      !rightHeader.text &&
      rightSub &&
      /^(?:каб|ауд)/i.test(rightSub.text)
    ) {
      colEnd++;
    }

    const groupWidth = colEnd - colStart + 1;
    const lessonsMap = new Map();
    const order = [];
    let lastNum = null;
    const rawRowsDebug = [];

    for (let r = target.row + target.rowSpan; r < grid.length; r++) {
      const row = grid[r] || [];

      // Останавливаемся, если ниже начинается вторая шапка групп
      const cellAtStart = row[colStart];
      if (cellAtStart && cellAtStart.row === r && isGroupToken(cellAtStart.text)) {
        break;
      }

      // Ищем номер пары и время в левых столбцах
      let rowNum = null;
      let rowTime = "";
      for (let c = 0; c < Math.min(colStart, 4); c++) {
        const leftCell = row[c];
        if (!leftCell || !leftCell.text) continue;
        const n = parseLessonNum(leftCell.text);
        if (n !== null && rowNum === null) rowNum = n;
        const tm = leftCell.text.match(/\b(\d{1,2}[:.]\d{2}\s*[-–—]\s*\d{1,2}[:.]\d{2})\b/);
        if (tm && !rowTime) rowTime = tm[1];
      }

      // Строки без номера пары (преподаватель, аудитория, время) относятся к текущей паре (lastNum)
      const isNewLesson = rowNum !== null && rowNum !== lastNum;
      const effectiveNum = rowNum !== null ? rowNum : lastNum;

      const parts = [];
      const seenInRow = new Set();
      for (let c = colStart; c <= colEnd; c++) {
        const cell = row[c];
        if (!cell || seenInRow.has(cell)) continue;
        seenInRow.add(cell);

        // Пропускаем сквозные строки-подвалы на всю ширину таблицы
        if (cell.colSpan > groupWidth + 2) continue;

        // Не дублируем объединённую по вертикали ячейку внутри той же пары
        if (cell.row !== r && !isNewLesson) continue;

        if (cell.lines.length) {
          parts.push(...cell.lines);
        }
      }

      const joinedRow = parts.join(" ").trim();
      if (/^(?:предмет|дисциплина|преподаватель|ауд\.?|каб\.?|\s)+$/i.test(joinedRow)) {
        if (rowNum !== null) lastNum = rowNum;
        continue;
      }

      if (parts.length) {
        rawRowsDebug.push({ r, rowNum, effectiveNum, rowTime, parts });
        const key = effectiveNum !== null ? `p_${effectiveNum}` : `r_${r}`;
        if (!lessonsMap.has(key)) {
          lessonsMap.set(key, { num: effectiveNum, timeHint: rowTime, lines: [] });
          order.push(key);
        }
        const bucket = lessonsMap.get(key);
        if (rowTime && !bucket.timeHint) bucket.timeHint = rowTime;
        for (const line of parts) {
          if (!bucket.lines.includes(line)) bucket.lines.push(line);
        }
      }

      if (rowNum !== null) lastNum = rowNum;
    }

    return {
      layout: "columns",
      target: { row: target.row, col: colStart, colEnd, text: target.text },
      lessons: order.map(k => lessonsMap.get(k)),
      rawRowsDebug
    };
  }

  return null;
}

// ============================================
// ФОРМАТИРОВАНИЕ ПОД KWGT
// ============================================

function getBellTime(num, shift, isFriday, rawNumList) {
  if (!num) return "";
  let effectiveNum = num;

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

function formatShortDate(dateFull, dayObj) {
  const months = {
    "января": "01", "февраля": "02", "марта": "03", "апреля": "04",
    "мая": "05", "июня": "06", "июля": "07", "августа": "08",
    "сентября": "09", "октября": "10", "ноября": "11", "декабря": "12"
  };

  const dm1 = (dateFull || "").match(/(\d{1,2})\s+(января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)/i);
  if (dm1) return `${dm1[1].padStart(2, "0")}.${months[dm1[2].toLowerCase()]} · ${dayObj.key}`;

  const dm2 = (dateFull || "").match(/(\d{2})\.(\d{2})/);
  if (dm2) return `${dm2[1]}.${dm2[2]} · ${dayObj.key}`;

  return dayObj.name;
}

function matchTeacherLine(line) {
  // «Гонская О М», «Гонская О.М.», «Гонская О. М.»
  const m = line.match(
    /^([А-ЯЁA-Z][а-яёa-z]+(?:-[А-ЯЁA-Z][а-яёa-z]+)?)\s+([А-ЯЁA-Z])\.?\s+([А-ЯЁA-Z])\.?$/
  ) || line.match(
    /^([А-ЯЁA-Z][а-яёa-z]+(?:-[А-ЯЁA-Z][а-яёa-z]+)?)\s+([А-ЯЁA-Z])\.\s*([А-ЯЁA-Z])\.?$/
  );
  if (!m) return null;
  return `${m[1]} ${m[2]}.${m[3]}.`;
}

function buildPayload({ group, campus, shift, dayObj, pageUrl, dateFull, extracted, mskTime }) {
  const isFriday = dayObj.key === "пт";
  const rawNums = (extracted.lessons || []).map(l => l.num).filter(Boolean);

  const lessons = (extracted.lessons || []).map(item => {
    const joined = item.lines.join(" ").replace(/\s+/g, " ").trim();

    const rooms = [];
    const teachers = [];
    const subjectParts = [];

    const embeddedTime = (item.timeHint || joined).match(/\b(\d{1,2}[:.]\d{2}\s*[-–—]\s*\d{1,2}[:.]\d{2})\b/);

    for (const rawLine of item.lines) {
      const line = rawLine
        .replace(/\b\d{1,2}[:.]\d{2}\s*[-–—]\s*\d{1,2}[:.]\d{2}\b/g, "")
        .trim();
      if (!line) continue;

      // 1. Аудитория отдельной ячейкой (А301, Б205, 314, спортзал, с/з...)
      if (/^(?:(?:ауд|каб)\.?\s*)?(?:[а-яa-z]?\d{2,3}[а-яa-z]?|спортзал|с\/з|акт\.?\s*зал|маст\.?\s*\d*|б\/з)$/i.test(line)) {
        const cleanRoom = line.replace(/^(?:ауд|каб)\.?\s*/i, "").trim();
        if (cleanRoom && !rooms.includes(cleanRoom)) rooms.push(cleanRoom);
        continue;
      }

      // 2. Преподаватель (с точками или без точек)
      const teacherFormatted = matchTeacherLine(line);
      if (teacherFormatted) {
        if (!teachers.includes(teacherFormatted)) teachers.push(teacherFormatted);
        continue;
      }

      // 3. Предмет (если внутри строки прилипло «ауд. 301» — вытаскиваем)
      const inlineRoom = line.match(/(?:ауд|каб)\.?\s*([0-9а-яa-z/-]+)/i);
      if (inlineRoom && !rooms.includes(inlineRoom[1])) {
        rooms.push(inlineRoom[1]);
      }

      const cleanedSubj = line.replace(/(?:ауд|каб)\.?\s*[0-9а-яa-z/-]+/gi, "").trim();
      if (cleanedSubj) subjectParts.push(cleanedSubj);
    }

    const room = rooms.join(" / ");
    const teacher = teachers.join(" / ");
    const subject = (subjectParts.join(" / ") || joined)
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

  const dateShort = formatShortDate(dateFull, dayObj);
  const footer = `${campus} корп. · ${shift} см. · обн. ${mskTime}`;
  const text = lessons.length
    ? lessons.map(l => (l.subline ? `${l.line}\n     ${l.subline}` : l.line)).join("\n\n")
    : "Нет занятий";

  return {
    ok: true,
    group,
    campus,
    shift,
    day: dayObj.name,
    dateFull: dateFull || dayObj.name,
    dateShort,
    footer,
    updated: mskTime,
    pdfUrl: pageUrl,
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
  const campus = parseInt(req.query?.campus || DEFAULT_CAMPUS, 10) || DEFAULT_CAMPUS;
  const shift = parseInt(req.query?.shift || DEFAULT_SHIFT, 10) || DEFAULT_SHIFT;
  const debug = req.query?.debug === "1";
  const format = String(req.query?.format || "json").toLowerCase();

  try {
    const msk = getMoscowNow();
    const { dow: targetDow, isAuto } = resolveTargetDay(req.query?.day, msk);

    const daysToTry = isAuto && targetDow === 0 ? [0, 1] : [targetDow];
    const debugLog = [];

    for (const tryDow of daysToTry) {
      const dayObj = DAYS[tryDow];
      let fetched;
      try {
        fetched = await fetchScheduleHtml(campus, shift, dayObj.slug);
      } catch (e) {
        debugLog.push({ day: dayObj.name, fetchError: e?.message || String(e) });
        continue;
      }

      const tables = parseTables(fetched.html);
      const extracted = extractGroupFromTables(tables, group);
      const dateFull = extractDateFromHtml(fetched.html);

      if (extracted && (extracted.lessons.length > 0 || tryDow === daysToTry[daysToTry.length - 1])) {
        const payload = buildPayload({
          group,
          campus,
          shift,
          dayObj,
          pageUrl: fetched.url,
          dateFull,
          extracted,
          mskTime: msk.timeStr
        });

        res.setHeader("Cache-Control", "public, s-maxage=300, stale-while-revalidate=600");

        if (debug) {
          return res.status(200).json({
            ...payload,
            debug: {
              encoding: fetched.encoding,
              tablesCount: tables.length,
              layout: extracted.layout,
              target: extracted.target,
              rawRowsDebug: extracted.rawRowsDebug
            }
          });
        }

        if (format === "text") {
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          return res.status(200).send(`${payload.group} · ${payload.dateShort}\n\n${payload.text}\n\n${payload.footer}`);
        }

        return res.status(200).json(payload);
      }

      debugLog.push({
        day: dayObj.name,
        url: fetched.url,
        encoding: fetched.encoding,
        tablesCount: tables.length
      });
    }

    return res.status(404).json({
      ok: false,
      group,
      campus,
      shift,
      error: `Группа ${group} не найдена в таблице (${campus} корп., ${shift} смена)`,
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
