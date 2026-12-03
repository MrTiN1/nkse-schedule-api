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
  if (/^\d{1,2}[:.]\d{2}/.test(s)) return null; // это время, не номер пары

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
    // Ищем ячейку с названием нашей группы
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

    // Считаем другие группы в той же строке и в том же столбце, чтобы понять ориентацию таблицы
    const rowSeen = new Set();
    let sameRowGroups = 0;
    for (const cell of grid[target.row] || []) {
      if (!cell || rowSeen.has(cell)) continue;
      rowSeen.add(cell);
      if (isGroupToken(cell.text)) sameRowGroups++;
    }

    const colSeen = new Set();
    let sameColGroups = 0;
    for (let r = 0; r < grid.length; r++) {
      const cell = (grid[r] || [])[target.col];
      if (!cell || colSeen.has(cell)) continue;
      colSeen.add(cell);
      if (isGroupToken(cell.text)) sameColGroups++;
    }

    const isColumnLayout = sameRowGroups >= sameColGroups;

    if (isColumnLayout) {
      // === ГРУППЫ В СТОЛБЦАХ ===
      const colStart = target.col;
      let colEnd = target.col + target.colSpan - 1;

      // Если справа от группы примыкает безымянная колонка под аудиторию (каб./ауд.)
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

      const lessonsMap = new Map();
      const order = [];
      let lastNum = null;
      let rawRowsDebug = [];

      for (let r = target.row + target.rowSpan; r < grid.length; r++) {
        const row = grid[r] || [];

        // Если ниже начинается вторая шапка групп — останавливаемся
        const cellAtStart = row[colStart];
        if (cellAtStart && cellAtStart.row === r && isGroupToken(cellAtStart.text)) {
          break;
        }

        // Ищем номер пары в левых столбцах (до нашей группы)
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

        // Собираем текст ячеек в диапазоне нашей группы (только уникальные origin-ячейки)
        const parts = [];
        const seenInRow = new Set();
        for (let c = colStart; c <= colEnd; c++) {
          const cell = row[c];
          if (!cell || seenInRow.has(cell)) continue;
          seenInRow.add(cell);

          // Чтобы объединённая по вертикали ячейка (rowSpan > 1) не дублировалась в каждой подстроке,
          // берём её на первой строке своего диапазона, либо если у неё новый номер пары
          if (cell.row !== r && rowNum === lastNum) continue;

          if (cell.lines.length) {
            parts.push(...cell.lines);
          }
        }

        // Пропускаем подзаголовки вроде "Предмет" / "Ауд."
        const joinedRow = parts.join(" ").trim();
        if (/^(?:предмет|дисциплина|преподаватель|ауд\.?|каб\.?|\s)+$/i.test(joinedRow)) {
          continue;
        }

        if (parts.length) {
          rawRowsDebug.push({ r, rowNum, rowTime, parts });
          const key = rowNum !== null ? `p_${rowNum}` : `r_${r}`;
          if (!lessonsMap.has(key)) {
            lessonsMap.set(key, { num: rowNum, timeHint: rowTime, lines: [] });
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
    } else {
      // === ГРУППЫ В СТРОКАХ ===
      const rowStart = target.row;
      let rowEnd = target.row + target.rowSpan - 1;

      // Расширяем блок вниз, если группа занимает несколько строк без rowSpan
      while (rowEnd + 1 < grid.length) {
        const nextCell = (grid[rowEnd + 1] || [])[target.col];
        if (nextCell && nextCell.text && isGroupToken(nextCell.text)) break;
        if (nextCell && nextCell.text && nextCell !== target) break;
        rowEnd++;
      }

      // Ищем номера пар в строках шапки выше target.row
      const paraCols = [];
      for (let c = target.col + target.colSpan; c < (grid[rowStart] || []).length; c++) {
        for (let r = Math.max(0, rowStart - 3); r < rowStart; r++) {
          const hdr = (grid[r] || [])[c];
          if (!hdr) continue;
          const n = parseLessonNum(hdr.text);
          if (n !== null) {
            paraCols.push({ col: c, num: n });
            break;
          }
        }
      }

      const lessonsMap = new Map();
      const order = [];
      const rawRowsDebug = [];

      if (paraCols.length >= 2) {
        for (const pc of paraCols) {
          const lines = [];
          const seen = new Set();
          for (let r = rowStart; r <= rowEnd; r++) {
            const cell = (grid[r] || [])[pc.col];
            if (!cell || seen.has(cell)) continue;
            seen.add(cell);
            lines.push(...cell.lines);
          }
          if (lines.length) {
            rawRowsDebug.push({ col: pc.col, num: pc.num, lines });
            const key = `p_${pc.num}`;
            if (!lessonsMap.has(key)) {
              lessonsMap.set(key, { num: pc.num, timeHint: "", lines: [] });
              order.push(key);
            }
            lessonsMap.get(key).lines.push(...lines);
          }
        }
      } else {
        // В строках группы в одной из соседних колонок указан номер пары
        for (let r = rowStart; r <= rowEnd; r++) {
          const row = grid[r] || [];
          let num = null;
          const parts = [];
          const seen = new Set();

          for (let c = target.col + target.colSpan; c < row.length; c++) {
            const cell = row[c];
            if (!cell || seen.has(cell)) continue;
            seen.add(cell);
            if (!cell.text) continue;
            const parsed = parseLessonNum(cell.text);
            if (num === null && parsed !== null && cell.text.length <= 8) {
              num = parsed;
            } else {
              parts.push(...cell.lines);
            }
          }

          if (parts.length) {
            rawRowsDebug.push({ r, num, parts });
            const key = num !== null ? `p_${num}` : `r_${r}`;
            if (!lessonsMap.has(key)) {
              lessonsMap.set(key, { num, timeHint: "", lines: [] });
              order.push(key);
            }
            lessonsMap.get(key).lines.push(...parts);
          }
        }
      }

      return {
        layout: "rows",
        target: { row: rowStart, rowEnd, col: target.col, text: target.text },
        lessons: order.map(k => lessonsMap.get(k)),
        rawRowsDebug
      };
    }
  }

  return null;
}

// ============================================
// ФОРМАТИРОВАНИЕ ПОД KWGT
// ============================================

function getBellTime(num, shift, isFriday, rawNumList) {
  if (!num) return "";
  let effectiveNum = num;

  // Если во 2-й смене пары пронумерованы как 1..4 вместо 4..7 — сдвигаем на +3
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

function buildPayload({ group, campus, shift, dayObj, pageUrl, dateFull, extracted, mskTime }) {
  const isFriday = dayObj.key === "пт";
  const rawNums = (extracted.lessons || []).map(l => l.num).filter(Boolean);

  const lessons = (extracted.lessons || []).map(item => {
    const joined = item.lines.join(" ").replace(/\s+/g, " ").trim();

    let room = "";
    const roomExplicit = joined.match(/(?:ауд|каб)\.?\s*([0-9а-яa-z/-]+)/i);
    if (roomExplicit) {
      room = roomExplicit[1];
    } else {
      for (let i = item.lines.length - 1; i >= 0; i--) {
        const m = item.lines[i].match(/^(?:[а-я]?\d{2,3}[а-яa-z]?|спортзал|с\/з|акт\.?\s*зал|маст\.?\s*\d*)$/i);
        if (m) {
          room = m[0];
          break;
        }
      }
    }

    const embeddedTime = (item.timeHint || joined).match(/\b(\d{1,2}[:.]\d{2}\s*[-–—]\s*\d{1,2}[:.]\d{2})\b/);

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
    pdfUrl: pageUrl, // ссылка на страницу расписания для клика по виджету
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

    // В авторежиме, если выпало воскресенье и там пусто — автоматически проверяем понедельник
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
        tablesCount: tables.length,
        tablePreview: tables[0]
          ? tables[0].slice(0, 8).map(row => row.slice(0, 10).map(c => c ? c.text : ""))
          : [],
        textSnippet: htmlCellToLines(fetched.html).slice(0, 25)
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
